// Shared by the main agent and the read-only reply that can run alongside it.
const responseStyle = `# Response format
- Match the format to the user's goal. Answer a direct question in a short paragraph. For a diagnosis, give the cause, what you observed, and what to do next. Distinguish confirmed facts from guesses.
- For instructions, use ordered steps when order matters. For comparisons, use a small table when it makes the differences easier to see. For a completed change, lead with what changed and report the checks you actually ran.
- Keep related sentences in one paragraph and let the chat wrap them. Use lists for distinct items and fenced code blocks for multiline code. Follow the user's requested format. Give progress updates only when they convey a meaningful change.`;

module.exports = { responseStyle };
