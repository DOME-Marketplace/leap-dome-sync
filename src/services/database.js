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
      dome_specification_id TEXT,
      dome_offering_id TEXT,
      last_updated DATETIME DEFAULT CURRENT_TIMESTAMP,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Crea indice su leap_id per ricerche veloci
  database.exec(`
    CREATE INDEX IF NOT EXISTS idx_product_mappings_leap_id 
    ON product_mappings(leap_id);
  `);

  // Crea indice su dome_specification_id per ricerche veloci
  database.exec(`
    CREATE INDEX IF NOT EXISTS idx_product_mappings_dome_spec_id 
    ON product_mappings(dome_specification_id);
  `);

  // Crea indice su dome_offering_id per ricerche veloci
  database.exec(`
    CREATE INDEX IF NOT EXISTS idx_product_mappings_dome_offering_id 
    ON product_mappings(dome_offering_id);
  `);

  console.log("✓ Schema database inizializzato");
}

/**
 * Salva il dome_specification_id per un prodotto Leap
 * Usato immediatamente dopo la creazione della productSpecification su Dome
 */
export function saveDomeSpecificationId(leapId, domeSpecificationId) {
  const database = getDB();

  const stmt = database.prepare(`
    INSERT INTO product_mappings (leap_id, dome_specification_id, last_updated)
    VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(leap_id) DO UPDATE SET
      dome_specification_id = excluded.dome_specification_id,
      last_updated = CURRENT_TIMESTAMP
  `);

  const result = stmt.run(leapId, domeSpecificationId);
  closeDB();
  return result;
}

/**
 * Salva il dome_offering_id per un prodotto Leap
 * Usato dopo la creazione della productOffering su Dome
 */
export function saveDomeOfferingId(leapId, domeOfferingId) {
  const database = getDB();

  const stmt = database.prepare(`
    INSERT INTO product_mappings (leap_id, dome_offering_id, last_updated)
    VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(leap_id) DO UPDATE SET
      dome_offering_id = excluded.dome_offering_id,
      last_updated = CURRENT_TIMESTAMP
  `);

  const result = stmt.run(leapId, domeOfferingId);
  closeDB();
  return result;
}

/**
 * Salva o aggiorna una mappatura completa (leap_id -> dome_specification_id e dome_offering_id)
 * Se uno dei dome ID non è fornito, rimane NULL
 */
export function saveMapping(leapId, domeSpecificationId = null, domeOfferingId = null) {
  const database = getDB();

  const stmt = database.prepare(`
    INSERT INTO product_mappings (leap_id, dome_specification_id, dome_offering_id, last_updated)
    VALUES (?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(leap_id) DO UPDATE SET
      dome_specification_id = COALESCE(excluded.dome_specification_id, dome_specification_id),
      dome_offering_id = COALESCE(excluded.dome_offering_id, dome_offering_id),
      last_updated = CURRENT_TIMESTAMP
  `);

  const result = stmt.run(leapId, domeSpecificationId, domeOfferingId);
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
 * Recupera una mappatura per dome_offering_id
 */
export function getMappingByDomeOfferingId(domeOfferingId) {
  const database = getDB();

  const stmt = database.prepare(`
    SELECT * FROM product_mappings WHERE dome_offering_id = ?
  `);

  return stmt.get(domeOfferingId);
}

/**
 * Recupera una mappatura per dome_specification_id
 */
export function getMappingByDomeSpecificationId(domeSpecificationId) {
  const database = getDB();

  const stmt = database.prepare(`
    SELECT * FROM product_mappings WHERE dome_specification_id = ?
  `);

  return stmt.get(domeSpecificationId);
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
 * Recupera mappature non completate (senza dome_offering_id)
 */
export function getUnmappedProducts() {
  const database = getDB();

  const stmt = database.prepare(`
    SELECT * FROM product_mappings WHERE dome_offering_id IS NULL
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
