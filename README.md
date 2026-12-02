# leap-dome-sync

Microservizio Node.js che sincronizza i prodotti del marketplace **Leap** (TOP-IX) verso il catalogo **DOME** (API TM Forum).

Per ogni prodotto Leap crea o aggiorna su DOME:

- una **productSpecification** (nome, descrizione, brand, caratteristiche dalle varianti, immagini);
- un **productOfferingPrice** "Contact us" (creato una sola volta);
- un **productOffering** nel catalogo configurato, che riferisce spec e price.

L'associazione Leap ↔ DOME è salvata in un database SQLite locale.

## Come funziona una sync

1. Legge da Leap tutte le categorie e i relativi prodotti.
2. Per ogni prodotto legge il mapping dal DB e, se esiste un offering, lo verifica con `GET /productOffering/{id}`:

| Risposta DOME | Azione |
|---|---|
| 200, offering attivo | **PATCH** di spec e offering (senza toccare `lifecycleStatus` né il price) |
| 200, offering `Retired` / `Obsolete` | **nessuna azione**: il prodotto resta fuori dal catalogo |
| 404 (ambiente ripulito) | reset del mapping e **ricreazione** da zero |
| altro errore (5xx, timeout, 401…) | prodotto **saltato**, errore nel log; mai ricreare nel dubbio |

3. Prodotti nuovi: **POST** spec → price → offering, salvando ogni ID appena creato. Se un tentativo precedente si era interrotto, spec e price già creati (e mai collegati a un offering) vengono riusati.

Una sola sync alla volta: se ne è già in corso una, `POST /sync` risponde **409** e lo scheduler salta il ciclo.

## Configurazione

Copia `.env.example` in `.env` e compila i valori. All'avvio la configurazione viene validata: se manca qualcosa di obbligatorio il servizio non parte e stampa cosa correggere.

| Variabile | Obbligatoria | Descrizione |
|---|---|---|
| `LEAP_MARKET_URL` | sì | URL del catalogo Leap |
| `DOME_MARKET_URL` | sì | Base URL API DOME (es. `https://dome-marketplace-sbx.org/catalog`) |
| `DOME_CATALOG_ID` | sì | Catalogo DOME in cui creare gli offering (`urn:ngsi-ld:catalog:…`) |
| `DOME_COMPANY_ID` | sì | Organizzazione Seller (`urn:ngsi-ld:organization:…`) |
| `DOME_TOKEN` | sì | JWT DOME (vedi [Token DOME](#token-dome)) |
| `DOME_ORGANIZATION` | consigliata | Valore dell'header `X-Organization` (es. `VATIT-…`) |
| `DOME_CATEGORIES` | no | Categorie degli offering: UUID separati da virgola o array JSON |
| `DOME_IMAGE_BASE_URL` | no | Base URL per immagini Leap con path relativo |
| `DOME_REFRESH_TOKEN` | no | Non ancora usato |
| `SCHEDULER_ENABLED` | no | `false` = una sola sync e uscita (default `true`) |
| `SCHEDULER_PATTERN` | no | Espressione cron (default `*/10 * * * *`) |
| `CONTROL_API_PORT` | no | Porta HTTP (default `3000`) |
| `DB_PATH` | no | Percorso DB SQLite (default `data/sync.db`) |
| `LOG_DIR` | no | Cartella del log errori (default `logs/`) |

### Token DOME

Al momento il token va estratto a mano dal JWT ottenuto con il login sulla piattaforma DOME e inserito in `DOME_TOKEN`. Il refresh automatico su 401 non è affidabile.

## Avvio

### Locale

```bash
npm install
npm start          # oppure: npm run dev (watch + debugger su :9229)
```

Sync singola senza API né scheduler:

```bash
SCHEDULER_ENABLED=false npm start
```

### Docker

```bash
docker compose up -d --build
```

- La configurazione arriva da `.env` tramite `env_file` (non è copiata nell'immagine).
- `./data` (DB) e `./logs` (log errori) sono montati come volumi e sopravvivono ai container.
- La porta 3000 è esposta solo su `127.0.0.1`.

### Debug con VSCode

```bash
docker compose -f compose.yml -f compose.debug.yml up --build
```

Poi in VSCode avvia la configurazione **Attach to Docker remote** (debugger su `localhost:9229`). In locale si può usare direttamente **Launch index.js (local)**.

## API

| Metodo | Path | Descrizione |
|---|---|---|
| `GET` | `/health` | Stato del servizio e dell'ultima sync (`inProgress`, `lastStartedAt`, `lastFinishedAt`, `lastStatus`, `lastError`) |
| `POST` | `/sync` | Avvia una sync e restituisce l'esito per prodotto; **409** se una sync è già in corso |

Gli stati per prodotto nella risposta di `/sync` sono: `ok`, `partial` (una delle due PATCH fallita), `retired` (offering ritirato, escluso), `skipped` (verifica fallita), `error`.

> `/sync` non ha autenticazione: non esporre la porta su reti non fidate.

## Dati e log

- **`data/sync.db`**: tabella `product_mappings` (`leap_id`, `dome_specification_id`, `dome_price_id`, `dome_offering_id`). Le migrazioni dello schema sono automatiche all'avvio.
- **`logs/sync-errors.log`**: una riga JSON per errore (step, messaggio, status HTTP, URL, body della risposta troncato). Gli header, e quindi il token, non vengono mai registrati.

## Struttura

```
src/
  index.js              avvio, validazione config, API Express
  env.js                validazione variabili d'ambiente
  scheduler.js          job cron
  controller.js         logica di sync (verifica, PATCH, POST, lock)
  transformer.js        mapping Leap → payload TM Forum DOME
  services/
    leapMarketApi.js    lettura prodotti Leap
    domeMarketApi.js    chiamate API DOME
    database.js         SQLite (mapping Leap ↔ DOME)
    errorLog.js         log errori su file
    tokenManager.js     refresh token DOME
```

## Limiti noti

- **Una sola istanza**: il lock contro sync concorrenti è in memoria.
- **Nessun change detection**: a ogni ciclo tutti i prodotti mappati vengono aggiornati con PATCH.
- **Paginazione Leap**: viene letta solo la prima pagina di prodotti per categoria.
- **Prodotti rimossi da Leap**: non vengono ritirati su DOME (in sandbox/dev la piattaforma ripulisce periodicamente).
- **Refresh token**: vedi [Token DOME](#token-dome).
