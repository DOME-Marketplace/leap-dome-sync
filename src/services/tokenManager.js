import fs from "fs";
import path from "path";
import axios from "axios";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const envPath = path.join(__dirname, "../../.env");

/**
 * Decodes a JWT without verifying it (only to read exp)
 */
function decodeJWT(token) {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    
    const payload = JSON.parse(Buffer.from(parts[1], "base64").toString());
    return payload;
  } catch (err) {
    console.error("JWT decode error:", err.message);
    return null;
  }
}

/**
 * Checks whether the token is expired
 * exp is in seconds (Unix timestamp)
 */
function isTokenExpired(token, bufferSeconds = 60) {
  const decoded = decodeJWT(token);
  if (!decoded || !decoded.exp) {
    return true; // If it cannot be decoded, treat it as expired
  }

  const now = Math.floor(Date.now() / 1000);
  const expiryTime = decoded.exp - bufferSeconds; // Safety margin before expiry
  return now >= expiryTime;
}

/**
 * Writes the token into the .env file
 */
function updateEnvToken(newToken) {
  try {
    let envContent = fs.readFileSync(envPath, "utf-8");

    // Replace the DOME_TOKEN line with the new value
    envContent = envContent.replace(
      /^DOME_TOKEN=.*$/m,
      `DOME_TOKEN=${newToken}`
    );

    fs.writeFileSync(envPath, envContent, "utf-8");
    console.log("✓ Token updated in .env");
    return true;
  } catch (err) {
    console.error("✗ Error updating .env:", err.message);
    return false;
  }
}

/**
 * Refreshes the token via the refresh endpoint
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

    console.log(`✓ New token received`);

    // Update the token in .env
    updateEnvToken(newAccessToken);

    // Update the in-memory environment variable for later requests
    process.env.DOME_TOKEN = newAccessToken;

    return newAccessToken;
  } catch (err) {
    console.error(`✗ Token refresh error: ${err.message}`);
    throw err;
  }
}

/**
 * Checks the token and refreshes it if needed
 * Returns a valid token (new or current)
 */
export async function ensureValidToken() {
  const currentToken = process.env.DOME_TOKEN;

  if (!currentToken) {
    throw new Error("DOME_TOKEN not configured in .env");
  }

  if (isTokenExpired(currentToken)) {
    console.log("⚠ Token expired, refreshing...");
    const refreshToken = process.env.DOME_REFRESH_TOKEN;
    return await refreshDomeToken(currentToken, refreshToken);
  }

  // Token still valid
  return currentToken;
}

/**
 * Hook to call before important API requests
 * Makes sure the token is valid, refreshing it otherwise
 */
export async function getValidToken() {
  return await ensureValidToken();
}
