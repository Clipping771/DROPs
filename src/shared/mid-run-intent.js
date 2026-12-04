'use strict';

// Shared by the composer and TaskManager so the visible status follows the actual route.
(function () {
  const designSubject = /\b(?:style|look|feel|theme|layout|design|ui|ux|website|site|page|homepage|interface|typography|palette|colors?|colours?|spacing)\b|(?:স্টাইল|ডিজাইন|ওয়েবসাইট|থিম|লেআউট)/i;
  const action = /\b(?:fix|solve|repair|debug|patch|edit|modify|change|update|add|create|build|implement|write|remove|delete|refactor|rename|install|run|test|deploy|commit|push|revert|undo|stop|cancel)\b/i;
  const actionRequest = /(?:^|[.!?\n,]\s*|\b(?:and|then|please|can you|could you)\s+)(?:fix|solve|repair|debug|edit|change|update|add|build|write|run|test|commit|push|remove|delete|stop|cancel|make|restyle|redesign|polish)\b|\b(?:thik\s*koro|baniye\s*dao|banao|fix\s*koro|kore\s*dao)\b|(?:ঠিক করো|করে দাও)/i;

  function statusQuestionLanguage(prompt) {
    const text = prompt.trim().replace(/[?!.।]+$/, '').trim();
    if (/^(?:(?:ekhon|এখন)\s+)?(?:(?:ki|kee|ky)\s+(?:korcho|korchho|korco|korso|korteso)|koto\s+dur|(?:কি|কী)\s+(?:করছ|করছো|করতেছো|করতেছ)|কত\s+দূর)(?:\s+(?:ekhon|এখন))?$/i.test(text)) return 'bn';
    if (/^(?:what are you doing(?: (?:right )?now)?|any (?:updates?|progress)|current status|status update)$/i.test(text)) return 'en';
    return '';
  }

  function isStandaloneQuestion(prompt) {
    const text = prompt.trim();
    return !!statusQuestionLanguage(text) || /^(?:why|what|how|when|where|which|who|is|are|does|did)\s|^(?:please\s+)?(?:explain|can you explain)\b|^i\s+(?:need|want)\s+to\s+(?:know|understand)\b|\b(?:keno|kivabe|kibhabe|ki mone hoy|koto dur)\b|(?:কেন|কীভাবে|কিভাবে|কত দূর)/i.test(text)
      && !actionRequest.test(text);
  }

  function classifyMidRunRequest(prompt, images = []) {
    const text = String(prompt || '').trim();
    const hasImages = Array.isArray(images) && images.length > 0;
    if (!hasImages && isStandaloneQuestion(text)) return 'inline';

    // Relative edits and design preferences amend the current brief.
    const request = text.replace(/^(?:(?:please|actually)[\s,]+|(?:can|could|would) you\s+)+/i, '');
    const relativeEdit = /^(?:make|polish|restyle|redesign|simplify)\s+(?:it|this)\b|\b(?:aro|aro\s+ektu)\s+(?:clean|modern|smooth|polished|compact)\s+(?:koro|kore\s*dao|chai)\b/i.test(request);
    const designDirection = /^(?:i\s+(?:need|want|prefer)\b|(?:make|use|keep|switch to|match|restyle|redesign|polish|simplify)\s+)/i.test(request)
      || /\b(?:chai|lagbe|banao|koro|kore\s*dao)\b|(?:চাই|লাগবে|বানাও|করো)/i.test(request);
    if (relativeEdit || (designDirection && designSubject.test(request))) return 'steer';

    if (hasImages || action.test(text)
      || /\b(?:thik\s*koro|baniye\s*dao|banao|check\s*koro|dekho\s*to)\b/i.test(text)
      || /\b(?:failed to fetch|not working|doesn'?t work|broken|crashed?|exception|kaj korche na|kaaj korche na|error (?:hocche|asche|docche))\b/i.test(text)) return 'queue';
    // Notes and corrections belong to the active run. Only a question needs its own reply.
    return /\?$/.test(text) ? 'inline' : 'steer';
  }

  const intent = { classifyMidRunRequest, isStandaloneQuestion, statusQuestionLanguage };
  if (typeof module === 'object' && module.exports) module.exports = intent;
  else window.MidRunIntent = intent;
})();
