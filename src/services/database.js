import Database from "better-sqlite3";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPath = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.resolve(__dirname, "../../data/sync.db");

let db = null;

/**
 * Ottiene l'istanza del database (singleton)
 */
export function getDB() {
  if (!db) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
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
      dome_price_id TEXT,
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

  // Migrazione: aggiunge dome_price_id ai DB creati prima dell'introduzione della colonna
  const columns = database.prepare("PRAGMA table_info(product_mappings)").all().map((c) => c.name);
  if (!columns.includes("dome_price_id")) {
    database.exec("ALTER TABLE product_mappings ADD COLUMN dome_price_id TEXT;");
    console.log("✓ Migrazione: aggiunta colonna dome_price_id");
  }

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
 * Salva il dome_price_id (productOfferingPrice collegato all'offering) per un prodotto Leap
 */
export function saveDomePriceId(leapId, domePriceId) {
  const database = getDB();

  const stmt = database.prepare(`
    INSERT INTO product_mappings (leap_id, dome_price_id, last_updated)
    VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(leap_id) DO UPDATE SET
      dome_price_id = excluded.dome_price_id,
      last_updated = CURRENT_TIMESTAMP
  `);

  const result = stmt.run(leapId, domePriceId);
  closeDB();
  return result;
}

/**
 * Azzera tutti gli ID Dome di un prodotto Leap (es. offering non più presente su Dome
 * dopo una pulizia dell'ambiente): la successiva creazione riparte da zero.
 */
export function clearDomeIds(leapId) {
  const database = getDB();

  const stmt = database.prepare(`
    UPDATE product_mappings
    SET dome_specification_id = NULL,
        dome_offering_id = NULL,
        dome_price_id = NULL,
        last_updated = CURRENT_TIMESTAMP
    WHERE leap_id = ?
  `);

  const result = stmt.run(leapId);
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
 * Chiude la connessione al database
 */
export function closeDB() {
  if (db) {
    db.close();
    db = null;
  }
}
