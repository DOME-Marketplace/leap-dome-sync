import fs from "fs";
import path from "path";
import axios from "axios";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const envPath = path.join(__dirname, "../../.env");

/**
 * Decodifica JWT senza verifica (solo per estrarre exp)
 */
function decodeJWT(token) {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    
    const payload = JSON.parse(Buffer.from(parts[1], "base64").toString());
    return payload;
  } catch (err) {
    console.error("Errore decodifica JWT:", err.message);
    return null;
  }
}

/**
 * Controlla se il token è scaduto
 * exp è in secondi (Unix timestamp)
 */
function isTokenExpired(token, bufferSeconds = 60) {
  const decoded = decodeJWT(token);
  if (!decoded || !decoded.exp) {
    return true; // Se non riusciamo a decodificare, consideriamo scaduto
  }

  const now = Math.floor(Date.now() / 1000);
  const expiryTime = decoded.exp - bufferSeconds; // Buffer di 60 secondi prima della scadenza
  return now >= expiryTime;
}

/**
 * Aggiorna il token nel file .env
 */
function updateEnvToken(newToken) {
  try {
    let envContent = fs.readFileSync(envPath, "utf-8");

    // Sostituisce la riga DOME_TOKEN con il nuovo valore
    envContent = envContent.replace(
      /^DOME_TOKEN=.*$/m,
      `DOME_TOKEN=${newToken}`
    );

    fs.writeFileSync(envPath, envContent, "utf-8");
    console.log("✓ Token aggiornato nel file .env");
    return true;
  } catch (err) {
    console.error("✗ Errore aggiornamento .env:", err.message);
    return false;
  }
}

/**
 * Refresha il token con il refresh endpoint
 */
async function refreshDomeToken(currentToken, refreshToken) {
  try {
    console.log("🔄 Refreshing Dome token...");

    const refreshUrl = "https://dome-marketplace-sbx.org/logintoken";
    
    const response = await axios.get(refreshUrl, {
      headers: {
        Authorization: `Bearer ${currentToken}`
      }
    });

    const newAccessToken = response.data?.accessToken;
    if (!newAccessToken) {
      throw new Error("No accessToken in refresh response");
    }

    console.log(`✓ Nuovo token ricevuto`);

    // Aggiorna il token nel .env
    updateEnvToken(newAccessToken);

    // Aggiorna la variabile d'ambiente in memoria per usi successivi
    process.env.DOME_TOKEN = newAccessToken;

    return newAccessToken;
  } catch (err) {
    console.error(`✗ Errore refresh token: ${err.message}`);
    throw err;
  }
}

/**
 * Verifica il token e lo refresha se necessario
 * Ritorna il token valido (nuovo o attuale)
 */
export async function ensureValidToken() {
  const currentToken = process.env.DOME_TOKEN;

  if (!currentToken) {
    throw new Error("DOME_TOKEN non configurato in .env");
  }

  if (isTokenExpired(currentToken)) {
    console.log("⚠ Token scaduto, esecuzione refresh...");
    const refreshToken = process.env.DOME_REFRESH_TOKEN;
    return await refreshDomeToken(currentToken, refreshToken);
  }

  // Token ancora valido
  return currentToken;
}

/**
 * Hook da chiamare prima di ogni richiesta API importante
 * Assicura che il token sia valido, altrimenti lo refresha
 */
export async function getValidToken() {
  return await ensureValidToken();
}
