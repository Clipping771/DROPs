// Permission-mode predicates shared by the agent loop modules (agent.js, agent-turn.js, agent-completion.js,
// agent-tool-dispatch.js).
const isPlanMode = (mode) => mode === 'plan' || mode === 'architect';
const isReviewMode = (mode) => mode === 'review';
const requiresSandbox = (mode) => mode === 'sandbox' || mode === 'auto-review';
const isCodeAutoMode = (mode) => mode === 'auto-edit' || mode === 'code';
// Verification commands auto review may run inside an offline Docker sandbox without asking.
const sandboxCheck = /^(?:npm test|(?:npm|pnpm|yarn|bun) run (?:check|lint|typecheck|test|build)|node --test)$/;

module.exports = { isPlanMode, isReviewMode, requiresSandbox, isCodeAutoMode, sandboxCheck };
