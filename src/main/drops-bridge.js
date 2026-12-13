// @ts-check
// Phase 2 Universal Connector Bridge (`drops-bridge`):
// - Versioned `list_actions` with JSON Schema validation
// - Typed SDK generation & sandboxed Code Mode execution
// - Test-verified adapter cache
// - Day-1 safety controls (schema validation, destructive approval, audit log)
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { AjvJsonSchemaValidator } = require('@modelcontextprotocol/sdk/validation/ajv');
const { recordConnectorAudit } = require('./connector-policy');

const BRIDGE_PROTOCOL_VERSION = '1.0.0';
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/**
 * Default path for the test-verified adapter cache file.
 * @returns {string}
 */
function defaultAdapterCachePath() {
  const brand = require('./brand');
  if (brand.env('CONNECTOR_CACHE_FILE')) return brand.env('CONNECTOR_CACHE_FILE');
  if (process.env.NODE_TEST_CONTEXT) {
    return path.join(os.tmpdir(), `drops-adapter-cache-test-${process.pid}.json`);
  }
  return path.join(brand.appDataDir(), 'connector-adapter-cache.json');
}

/**
 * Validate an action contract exposed by a bridge adapter.
 * @param {any} action
 * @returns {{ name: string, description: string, version: string, destructive: boolean, inputSchema: Record<string, any>, outputSchema?: Record<string, any> }}
 */
function normalizeActionSpec(action) {
  if (!action || typeof action !== 'object') {
    throw new Error('Bridge action must be an object.');
  }
  const name = String(action.name || '').trim();
  if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(name)) {
    throw new Error(`Invalid bridge action name: "${name}".`);
  }
  const version = String(action.version || '1.0.0').trim();
  if (!SEMVER_RE.test(version)) {
    throw new Error(`Action "${name}" has invalid semver version "${version}".`);
  }
  const inputSchema = action.inputSchema && typeof action.inputSchema === 'object'
    ? action.inputSchema
    : { type: 'object', properties: {} };
  if (inputSchema.type !== 'object') {
    throw new Error(`Action "${name}" inputSchema must have type "object".`);
  }
  const outputSchema = action.outputSchema && typeof action.outputSchema === 'object'
    ? action.outputSchema
    : undefined;
  return {
    name,
    description: String(action.description || '').slice(0, 300),
    version,
    destructive: !!action.destructive,
    inputSchema,
    ...(outputSchema ? { outputSchema } : {}),
  };
}

/**
 * Compute a deterministic contract hash for an adapter's name, version, and action schemas.
 * @param {{ name: string, version: string, actions: Array<any> }} adapter
 * @returns {string}
 */
function adapterContractHash(adapter) {
  const specs = (adapter.actions || []).map((a) => normalizeActionSpec(a));
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ name: adapter.name, version: adapter.version, specs }))
    .digest('hex');
}

/**
 * Read the persisted adapter cache object.
 * @param {string} [cachePath]
 * @returns {Record<string, any>}
 */
function loadAdapterCache(cachePath = defaultAdapterCachePath()) {
  try {
    if (!fs.existsSync(cachePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Verify an adapter's contract and smokeTest, and cache it only if verification passes.
 * @param {{ name: string, version: string, actions: Array<any>, smokeTest: () => Promise<{ ok: boolean, details?: string }> | { ok: boolean, details?: string } }} adapter
 * @param {string} [cachePath]
 * @returns {Promise<{ verified: boolean, cacheKey: string, version: string, contractHash: string, error?: string }>}
 */
async function verifyAndCacheAdapter(adapter, cachePath = defaultAdapterCachePath()) {
  const name = String(adapter?.name || '').trim();
  const version = String(adapter?.version || '').trim();
  if (!name || !SEMVER_RE.test(version)) {
    return { verified: false, cacheKey: name, version, contractHash: '', error: 'Adapter requires a valid name and semver version.' };
  }
  if (typeof adapter?.smokeTest !== 'function') {
    return { verified: false, cacheKey: name, version, contractHash: '', error: 'Adapter must provide a smokeTest() before caching.' };
  }

  let specs;
  try {
    specs = (adapter.actions || []).map((a) => normalizeActionSpec(a));
  } catch (err) {
    return { verified: false, cacheKey: name, version, contractHash: '', error: err.message };
  }

  let smoke;
  try {
    smoke = await adapter.smokeTest();
  } catch (err) {
    return { verified: false, cacheKey: name, version, contractHash: '', error: err?.message || 'smokeTest threw' };
  }
  if (!smoke || smoke.ok !== true) {
    return { verified: false, cacheKey: name, version, contractHash: '', error: smoke?.details || 'smokeTest did not return { ok: true }.' };
  }

  const contractHash = adapterContractHash({ name, version, actions: specs });
  const cache = loadAdapterCache(cachePath);
  cache[name] = {
    name,
    version,
    protocolVersion: BRIDGE_PROTOCOL_VERSION,
    contractHash,
    verified: true,
    verifiedAt: new Date().toISOString(),
    actions: specs,
  };
  fs.mkdirSync(path.dirname(cachePath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(cachePath, JSON.stringify(cache, null, 2), { encoding: 'utf8', mode: 0o600 });
  try { require('./store').restrictFilePermissions?.(cachePath, { isDir: false }); } catch { /* best effort */ }

  return { verified: true, cacheKey: name, version, contractHash };
}

/**
 * Retrieve a cached adapter entry only if it is verified and matches the expected version.
 * @param {string} name
 * @param {string} [expectedVersion]
 * @param {string} [cachePath]
 * @returns {Record<string, any> | null}
 */
function getCachedAdapter(name, expectedVersion, cachePath = defaultAdapterCachePath()) {
  const cache = loadAdapterCache(cachePath);
  const entry = cache[String(name || '').trim()];
  if (!entry || entry.verified !== true) return null;
  if (expectedVersion && entry.version !== expectedVersion) return null;
  return entry;
}

class DropsBridge {
  constructor() {
    /** @type {Map<string, { name: string, version: string, actions: Map<string, { spec: ReturnType<typeof normalizeActionSpec>, handler: Function, validate: any }> }>} */
    this.adapters = new Map();
    this.validator = new AjvJsonSchemaValidator();
  }

  /**
   * Register an in-process or bridged software adapter.
   * @param {{ name: string, version: string, actions: Array<any> }} adapter
   */
  registerAdapter(adapter) {
    const name = String(adapter?.name || '').trim();
    const version = String(adapter?.version || '').trim();
    if (!name || !SEMVER_RE.test(version)) {
      throw new Error('Adapter requires a non-empty name and semver version (e.g. 1.0.0).');
    }
    const actions = new Map();
    for (const raw of adapter.actions || []) {
      if (typeof raw?.handler !== 'function') {
        throw new Error(`Bridge action "${raw?.name || 'unknown'}" must define a handler function.`);
      }
      const spec = normalizeActionSpec(raw);
      const validate = this.validator.getValidator(spec.inputSchema);
      actions.set(spec.name, { spec, handler: raw.handler, validate });
    }
    this.adapters.set(name, { name, version, actions });
  }

  /**
   * Return versioned `list_actions` metadata including JSON Schemas.
   * @param {string} adapterName
   */
  listActions(adapterName) {
    const entry = this.adapters.get(String(adapterName || '').trim());
    if (!entry) throw new Error(`Unknown bridge adapter: "${adapterName}".`);
    return {
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      adapter: entry.name,
      adapterVersion: entry.version,
      actions: [...entry.actions.values()].map((a) => a.spec),
    };
  }

  /**
   * Generate a typed JavaScript/JSDoc SDK wrapper from `list_actions`.
   * @param {string} adapterName
   * @returns {string}
   */
  generateTypedSdk(adapterName) {
    const { protocolVersion, adapter, adapterVersion, actions } = this.listActions(adapterName);
    const methods = actions.map((a) => {
      const props = Object.entries(a.inputSchema?.properties || {})
        .map(([k, v]) => `${k}${Array.isArray(a.inputSchema?.required) && a.inputSchema.required.includes(k) ? '' : '?'}: ${v?.type || 'any'}`)
        .join(', ');
      return [
        `  /** ${a.description || a.name} (v${a.version}${a.destructive ? ', destructive' : ''})`,
        `   * @param {{ ${props} }} params */`,
        `  async ${a.name}(params = {}) { return invoke('${adapter}', '${a.name}', params); },`,
      ].join('\n');
    }).join('\n');
    return `// Typed SDK for ${adapter} v${adapterVersion} (drops-bridge protocol v${protocolVersion})\nexport function create${adapter.replace(/[^A-Za-z0-9]/g, '')}Sdk(invoke) {\n  return {\n${methods}\n  };\n}\n`;
  }

  /**
   * Invoke a single bridge action with JSON Schema validation, destructive approval guard, and audit logging.
   * @param {string} adapterName
   * @param {string} actionName
   * @param {Record<string, any>} [params]
   * @param {{ approved?: boolean, sessionId?: string }} [opts]
   */
  async invoke(adapterName, actionName, params = {}, opts = {}) {
    const entry = this.adapters.get(String(adapterName || '').trim());
    if (!entry) throw new Error(`Unknown bridge adapter: "${adapterName}".`);
    const act = entry.actions.get(String(actionName || '').trim());
    if (!act) throw new Error(`Unknown action "${actionName}" on adapter "${adapterName}".`);

    const input = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
    if (!act.validate(input).valid) {
      recordConnectorAudit({
        tier: 3,
        connector: entry.name,
        action: act.spec.name,
        outcome: 'error',
        destructive: act.spec.destructive,
        sessionId: opts.sessionId,
        details: 'Schema validation failed',
      });
      throw new Error(`Invalid parameters for ${entry.name}.${act.spec.name}: input does not match JSON Schema.`);
    }

    if (act.spec.destructive && !opts.approved) {
      recordConnectorAudit({
        tier: 3,
        connector: entry.name,
        action: act.spec.name,
        outcome: 'denied',
        destructive: true,
        approvedBy: 'denied',
        sessionId: opts.sessionId,
        details: 'Destructive bridge action requires explicit human approval',
      });
      throw new Error(`Approval required: ${entry.name}.${act.spec.name} is marked destructive.`);
    }

    try {
      const result = await act.handler(input);
      recordConnectorAudit({
        tier: 3,
        connector: entry.name,
        action: act.spec.name,
        outcome: 'ok',
        destructive: act.spec.destructive,
        approvedBy: act.spec.destructive ? 'user' : 'bridge',
        sessionId: opts.sessionId,
      });
      return result;
    } catch (err) {
      recordConnectorAudit({
        tier: 3,
        connector: entry.name,
        action: act.spec.name,
        outcome: 'error',
        destructive: act.spec.destructive,
        sessionId: opts.sessionId,
        details: err?.message || 'Bridge action failed',
      });
      throw err;
    }
  }

  /**
   * Code Mode: run a multi-step script in a sandboxed VM exposing only typed `sdk` methods.
   * @param {string} adapterName
   * @param {string} code
   * @param {{ approved?: boolean, sessionId?: string, timeoutMs?: number }} [opts]
   */
  async runCodeMode(adapterName, code, opts = {}) {
    const entry = this.adapters.get(String(adapterName || '').trim());
    if (!entry) throw new Error(`Unknown bridge adapter: "${adapterName}".`);
    const logs = [];
    const sdk = Object.create(null);
    for (const [name] of entry.actions) {
      sdk[name] = (params) => this.invoke(entry.name, name, params, opts);
    }
    const sandbox = Object.create(null);
    sandbox.sdk = Object.freeze(sdk);
    sandbox.log = (...args) => logs.push(args.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
    const ctx = vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } });
    const wrapped = `(async () => {\n${String(code || '')}\n})()`;
    const timeoutMs = Math.max(100, Math.min(30000, Number(opts.timeoutMs) || 5000));
    const result = await vm.runInContext(wrapped, ctx, { timeout: timeoutMs });
    return { ok: true, result, logs };
  }
}

module.exports = {
  BRIDGE_PROTOCOL_VERSION,
  DropsBridge,
  defaultAdapterCachePath,
  normalizeActionSpec,
  adapterContractHash,
  verifyAndCacheAdapter,
  getCachedAdapter,
};
