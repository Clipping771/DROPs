# A1: Phone Access — Security Design

Status: **Draft for owner review** (no network listener ships until approved).

## Goals
Allow the owner to monitor running tasks, read answers, send messages, approve/deny tool calls, and stop runs from a phone without exposing DROPs or the host computer to unauthorized access.

## Non-Negotiable Guarantees
1. **No open port by default:** Remote phone access is disabled on every fresh install. Nothing listens on `0.0.0.0` or LAN interfaces unless the owner explicitly turns on **Phone Access** in Settings.
2. **No cloud account or unencrypted traffic:** All communication between the phone and desktop is encrypted end-to-end.
3. **One-tap revoke:** A single button in the desktop UI immediately invalidates all paired phone tokens/keys, closes active connections, and stops the listener.

---

## 1. Transport & Network Exposure
- **Default state:** `phoneAccessEnabled: false`. Zero sockets opened.
- **Local / Tailscale mode (recommended):** Binds only to the chosen interface (e.g. Tailscale IP `100.x.y.z` or LAN IP on an explicit port) over HTTPS/WSS using a locally generated self-signed ECDSA P-256 certificate pinned during pairing.
- **Optional Outbound Relay mode (for cellular access):** Desktop opens an outbound WSS connection to an owner-configured relay; payloads are E2E-encrypted before leaving the desktop so the relay sees only ciphertext.

## 2. Pairing Flow (Zero-Trust Setup)
1. Owner clicks **Pair a phone** on desktop → DROPs generates:
   - An ephemeral **X25519 keypair** (`desktopPub`, `desktopPriv`)
   - A **6-digit one-time pairing code** (valid for 120 seconds, single-use, rate-limited to 3 wrong tries → auto-expire)
   - A QR code containing `{ endpoint, certFingerprint, pairingId, desktopPub }` (never the secret code; the owner types the 6-digit code or scans a separate short-lived secret).
2. Phone submits `{ phonePub, deviceName, hmac(code, phonePub || desktopPub) }`.
3. Desktop verifies the HMAC, displays `"Allow <deviceName> to control DROPs?"` on screen, and only stores `deviceId`, `deviceName`, and `phonePub` (encrypted via OS key store / DPAPI) after the owner clicks **Allow**.

## 3. Session Encryption & Authentication
- Every request/WebSocket frame is authenticated using the paired device's Ed25519/X25519 session key (derived via HKDF-SHA256) with:
  - **AEAD encryption:** `ChaCha20-Poly1305` (or `AES-256-GCM`) over TLS/WSS.
  - **Replay protection:** Strictly increasing `seq` counter + timestamp window (`±30s`).
  - **Short-lived session tokens:** Rotated every 15 minutes; stored only in memory on desktop.

## 4. Capabilities & Guardrails
| Action on phone | Allowed | Notes |
|---|---|---|
| View active sessions, steps, answers | Yes | Secrets redacted via `shell.redact()` |
| Send message / steer / queue | Yes | Tagged `source: 'phone'` in audit log |
| Stop current run | Yes | Immediate `abortController.abort()` |
| Approve / Deny waiting tool card | Yes | Full diff/command/site shown before tap |
| Change Settings / API keys / Safety rules | **No** | Desktop-only |
| Read raw `.env` / credential files | **No** | Blocked by existing credential guards |

## 5. One-Tap Revoke
- Clicking **Revoke all phones** (or revoking an individual device in Settings → Devices):
  1. Clears `pairedDevices` from encrypted `store` (`dpapi`/keychain).
  2. Broadcasts `auth:revoked` and destroys every active WebSocket/HTTP session immediately.
  3. Closes the listener socket if `phoneAccessEnabled` is turned off.
