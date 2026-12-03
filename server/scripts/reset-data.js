import 'dotenv/config';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../db/database.js';

/**
 * Vide les données de NOVA en conservant les accès administrateur.
 *
 *   node server/scripts/reset-data.js                       → simulation (rien n'est supprimé)
 *   CONFIRM_DB_NAME=<nom_base> node server/scripts/reset-data.js --yes [--uploads] [--keep-role=governor]
 *
 * Conservé : comptes nova_users de rôle « admin » (téléphone, mot de passe, MFA),
 *            rôles et permissions (RBAC), et les lignes liées aux comptes admin (user_id).
 * Supprimé : tout le reste (patients, médecins, pharmacies, ordonnances, journaux, comptes non-admin…).
 * Avec --uploads : supprime aussi les fichiers du dossier data/uploads.
 *
 * Sécurités : confirmation par le nom de la base, instantané des comptes conservés (data/backups, droits 600),
 *             vérification finale (admins intacts, tables vidées). Avec --keep-role=<rôle> (répétable),
 *             d'autres rôles sont conservés en plus de « admin ».
 *
 * Ne lance PAS initDb() : aucun seed démo n'est réinséré. Gardez SEED_DEMO=false ensuite.
 */

const KEEP_WHOLE = new Set(['nova_roles', 'nova_permissions', 'nova_role_permissions']);
const ADMIN_ROLE = 'admin';
const keepRoles = [ADMIN_ROLE, ...process.argv.filter((a) => a.startsWith('--keep-role=')).map((a) => a.slice(12).trim()).filter(Boolean)];
const rolePlaceholders = keepRoles.map(() => '?').join(',');

const apply = process.argv.includes('--yes');
const wipeUploads = process.argv.includes('--uploads');
const dbName = process.env.DB_NAME || 'sika_sante';

if (apply && process.env.CONFIRM_DB_NAME !== dbName) {
  console.error(`Confirmation requise : relancez avec CONFIRM_DB_NAME=${dbName} (nom exact de la base visée).`);
  process.exit(1);
}

const conn = await pool.getConnection();
try {
  const [tableRows] = await conn.query(
    `SELECT TABLE_NAME AS name FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME`,
    [dbName]
  );
  const [userIdCols] = await conn.query(
    `SELECT TABLE_NAME AS name FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = ? AND COLUMN_NAME = 'user_id'`,
    [dbName]
  );
  const hasUserId = new Set(userIdCols.map((r) => r.name));

  const [admins] = await conn.query(`SELECT id, phone, name FROM nova_users WHERE role IN (${rolePlaceholders})`, keepRoles);
  if (!admins.length) {
    console.error('Aucun compte admin trouvé dans nova_users : arrêt pour ne pas vous enfermer dehors.');
    process.exit(1);
  }
  const adminIds = admins.map((a) => a.id);
  const placeholders = adminIds.map(() => '?').join(',');

  console.log(`Base : ${dbName}  |  mode : ${apply ? 'SUPPRESSION' : 'simulation'}`);
  console.log(`Admins conservés (${admins.length}) : ${admins.map((a) => `${a.name || '?'} (${a.phone})`).join(', ')}\n`);

  const plan = [];
  for (const { name } of tableRows) {
    const [[{ total }]] = await conn.query(`SELECT COUNT(*) AS total FROM \`${name}\``);
    let action = 'truncate';
    if (KEEP_WHOLE.has(name)) action = 'keep';
    else if (name === 'nova_users') action = 'delete-non-admin';
    else if (hasUserId.has(name)) action = 'delete-non-admin-rows';
    plan.push({ name, total: Number(total), action });
  }
  for (const p of plan) console.log(`${p.action.padEnd(22)} ${p.name} (${p.total} lignes)`);

  if (!apply) {
    console.log('\nSimulation terminée. Faites une sauvegarde (mysqldump), puis relancez avec --yes et CONFIRM_DB_NAME.');
  } else {
    // Instantané des comptes conservés (hash de mots de passe inclus) pour pouvoir les restaurer à la main.
    const [keptRows] = await conn.query(`SELECT * FROM nova_users WHERE role IN (${rolePlaceholders})`, keepRoles);
    const backupDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'data', 'backups');
    await mkdir(backupDir, { recursive: true });
    const backupFile = path.join(backupDir, `reset-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    await writeFile(backupFile, JSON.stringify({ db: dbName, at: new Date().toISOString(), users: keptRows }, null, 2), { mode: 0o600 });
    console.log(`\nInstantané des comptes conservés : ${backupFile}`);

    await conn.query('SET FOREIGN_KEY_CHECKS = 0');
    for (const p of plan) {
      if (p.action === 'truncate') await conn.query(`TRUNCATE TABLE \`${p.name}\``);
      else if (p.action === 'delete-non-admin') await conn.query(`DELETE FROM nova_users WHERE role NOT IN (${rolePlaceholders})`, keepRoles);
      else if (p.action === 'delete-non-admin-rows') {
        await conn.query(`DELETE FROM \`${p.name}\` WHERE user_id IS NULL OR user_id NOT IN (${placeholders})`, adminIds);
      }
    }
    await conn.query('SET FOREIGN_KEY_CHECKS = 1');
    // Les comptes admin ne pointent plus vers des fiches patient/médecin/pharmacie supprimées.
    await conn.query(`UPDATE nova_users SET patient_id = NULL, doctor_id = NULL, pharmacy_id = NULL WHERE role IN (${rolePlaceholders})`, keepRoles);

    // Vérification finale : ne jamais annoncer un succès sans l'avoir contrôlé.
    const [[{ remaining }]] = await conn.query('SELECT COUNT(*) AS remaining FROM nova_users');
    const [[{ stray }]] = await conn.query(`SELECT COUNT(*) AS stray FROM nova_users WHERE role NOT IN (${rolePlaceholders})`, keepRoles);
    if (Number(remaining) !== admins.length || Number(stray) !== 0) {
      throw new Error(`Contrôle final en échec : ${remaining} comptes présents au lieu de ${admins.length}. Restaurez la sauvegarde.`);
    }
    for (const p of plan.filter((x) => x.action === 'truncate')) {
      const [[{ total }]] = await conn.query(`SELECT COUNT(*) AS total FROM \`${p.name}\``);
      if (Number(total) !== 0) throw new Error(`Contrôle final en échec : ${p.name} contient encore ${total} lignes.`);
    }
    console.log(`\nBase vidée et vérifiée. ${remaining} compte(s) conservé(s), tables vidées : ${plan.filter((x) => x.action === 'truncate').length}.`);

    if (wipeUploads) {
      const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'data', 'uploads');
      const entries = await readdir(dir).catch(() => []);
      for (const entry of entries) await rm(path.join(dir, entry), { recursive: true, force: true });
      console.log(`Fichiers supprimés dans ${dir} (${entries.length} éléments).`);
    }
  }
} catch (error) {
  console.error('Échec :', error.message);
  process.exitCode = 1;
} finally {
  conn.release();
  await pool.end();
}
