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
 * Returns the database instance (singleton)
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
 * Initializes the schema (creates the table if missing)
 */
export function initializeSchema() {
  const database = getDB();

  // Create the product_mappings table if missing
  database.exec(`
    CREATE TABLE IF NOT EXISTS product_mappings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      leap_id TEXT NOT NULL UNIQUE,
      dome_specification_id TEXT,
      dome_offering_id TEXT,
      dome_price_id TEXT,
      spec_hash TEXT,
      offering_hash TEXT,
      last_updated DATETIME DEFAULT CURRENT_TIMESTAMP,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Index on leap_id for fast lookups
  database.exec(`
    CREATE INDEX IF NOT EXISTS idx_product_mappings_leap_id
    ON product_mappings(leap_id);
  `);

  // Index on dome_specification_id for fast lookups
  database.exec(`
    CREATE INDEX IF NOT EXISTS idx_product_mappings_dome_spec_id
    ON product_mappings(dome_specification_id);
  `);

  // Index on dome_offering_id for fast lookups
  database.exec(`
    CREATE INDEX IF NOT EXISTS idx_product_mappings_dome_offering_id
    ON product_mappings(dome_offering_id);
  `);

  // Migrations: add columns missing from DBs created by older versions
  const columns = database.prepare("PRAGMA table_info(product_mappings)").all().map((c) => c.name);
  for (const column of ["dome_price_id", "spec_hash", "offering_hash"]) {
    if (!columns.includes(column)) {
      database.exec(`ALTER TABLE product_mappings ADD COLUMN ${column} TEXT;`);
      console.log(`✓ Migration: added column ${column}`);
    }
  }

  console.log("✓ Database schema initialized");
}

/**
 * Saves the dome_specification_id of a Leap product
 * Used right after the productSpecification is created on DOME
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
 * Saves the dome_offering_id of a Leap product
 * Used after the productOffering is created on DOME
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
 * Saves the dome_price_id (productOfferingPrice linked to the offering) of a Leap product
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
 * Clears all DOME ids of a Leap product (e.g. offering gone from DOME after an
 * environment cleanup): the next creation starts from scratch.
 */
export function clearDomeIds(leapId) {
  const database = getDB();

  const stmt = database.prepare(`
    UPDATE product_mappings
    SET dome_specification_id = NULL,
        dome_offering_id = NULL,
        dome_price_id = NULL,
        spec_hash = NULL,
        offering_hash = NULL,
        last_updated = CURRENT_TIMESTAMP
    WHERE leap_id = ?
  `);

  const result = stmt.run(leapId);
  closeDB();
  return result;
}

/**
 * Saves the fingerprint of the data last sent to DOME for the spec or the offering
 * (column: "spec_hash" | "offering_hash"). Used to skip PATCHes when nothing changed.
 */
export function saveHash(leapId, column, hash) {
  if (!["spec_hash", "offering_hash"].includes(column)) {
    throw new Error(`saveHash: invalid column ${column}`);
  }
  const database = getDB();

  const stmt = database.prepare(`
    UPDATE product_mappings
    SET ${column} = ?, last_updated = CURRENT_TIMESTAMP
    WHERE leap_id = ?
  `);

  const result = stmt.run(hash, leapId);
  closeDB();
  return result;
}

/**
 * Saves or updates a mapping (leap_id -> dome_specification_id and dome_offering_id)
 * DOME ids that are not provided keep their current value (NULL for new rows)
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
 * Returns the mapping for a leap_id
 */
export function getMappingByLeapId(leapId) {
  const database = getDB();

  const stmt = database.prepare(`
    SELECT * FROM product_mappings WHERE leap_id = ?
  `);

  return stmt.get(leapId);
}

/**
 * Closes the database connection
 */
export function closeDB() {
  if (db) {
    db.close();
    db = null;
  }
}
