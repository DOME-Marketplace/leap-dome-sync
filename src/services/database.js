import Database from "better-sqlite3";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPath = path.resolve(__dirname, "../../data/sync.db");

let db = null;

/**
 * Ottiene l'istanza del database (singleton)
 */
export function getDB() {
  if (!db) {
    db = new Database(dbPath);
    db.pragma("journal_mode = WAL");
    initializeSchema();
  }
  return db;
}

/**
 * Inizializza lo schema (crea la tabella se non esiste)
 */
export function initializeSchema() {
  const database = getDB();

  // Crea la tabella product_mappings se non esiste
  database.exec(`
    CREATE TABLE IF NOT EXISTS product_mappings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      leap_id TEXT NOT NULL UNIQUE,
      dome_id TEXT,
      last_updated DATETIME DEFAULT CURRENT_TIMESTAMP,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Crea indice su leap_id per ricerche veloci
  database.exec(`
    CREATE INDEX IF NOT EXISTS idx_product_mappings_leap_id 
    ON product_mappings(leap_id);
  `);

  // Crea indice su dome_id per ricerche veloci
  database.exec(`
    CREATE INDEX IF NOT EXISTS idx_product_mappings_dome_id 
    ON product_mappings(dome_id);
  `);

  console.log("✓ Schema database inizializzato");
}

/**
 * Salva o aggiorna una mappatura leap_id -> dome_id
 */
export function saveMapping(leapId, domeId) {
  const database = getDB();

  const stmt = database.prepare(`
    INSERT INTO product_mappings (leap_id, dome_id, last_updated)
    VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(leap_id) DO UPDATE SET
      dome_id = excluded.dome_id,
      last_updated = CURRENT_TIMESTAMP
  `);

  const result = stmt.run(leapId, domeId);
  closeDB();
  return result;
}

/**
 * Recupera una mappatura per leap_id
 */
export function getMappingByLeapId(leapId) {
  const database = getDB();

  const stmt = database.prepare(`
    SELECT * FROM product_mappings WHERE leap_id = ?
  `);

  return stmt.get(leapId);
}

/**
 * Recupera una mappatura per dome_id
 */
export function getMappingByDomeId(domeId) {
  const database = getDB();

  const stmt = database.prepare(`
    SELECT * FROM product_mappings WHERE dome_id = ?
  `);

  return stmt.get(domeId);
}

/**
 * Recupera tutte le mappature
 */
export function getAllMappings() {
  const database = getDB();

  const stmt = database.prepare(`
    SELECT * FROM product_mappings ORDER BY last_updated DESC
  `);

  return stmt.all();
}

/**
 * Recupera mappature non completate (senza dome_id)
 */
export function getUnmappedProducts() {
  const database = getDB();

  const stmt = database.prepare(`
    SELECT * FROM product_mappings WHERE dome_id IS NULL
  `);

  return stmt.all();
}

/**
 * Chiude la connessione al database
 */
export function closeDB() {
  if (db) {
    db.close();
    db = null;
  }
}

/**
 * Pulisce tutte le mappature (utile per reset/test)
 */
export function clearAllMappings() {
  const database = getDB();
  database.exec("DELETE FROM product_mappings;");
  console.log("✓ Tutte le mappature eliminate");
}
