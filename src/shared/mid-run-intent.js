'use strict';

// Shared by the composer and TaskManager so the visible status follows the actual route.
(function () {
  const designSubject = /\b(?:style|look|feel|theme|layout|design|ui|ux|website|site|page|homepage|interface|typography|palette|colors?|colours?|spacing)\b|(?:স্টাইল|ডিজাইন|ওয়েবসাইট|থিম|লেআউট)/i;
  const actionStart = /^(?:(?:and|then|also)\s+|(?:please|actually)[\s,]+|(?:can|could|would)\s+(?:you|we)\s+|i\s+(?:want|need)\s+(?:you\s+)?to\s+)*(?:fix|solve|repair|debug|patch|edit|modify|change|update|add|create|build|rebuild|implement|write|remove|delete|refactor|rename|install|run|rerun|re-run|test|deploy|commit|push|revert|undo|stop|cancel|make|restyle|redesign|polish|replace|check|review|inspect|use|keep|skip|switch to|don['’]t|do not|avoid)\b/i;
  const banglaAction = /\b(?:koro|kore\s*(?:dao|den)|banao|baniye\s*dao|dekho\s*to|chalao|dao)\b|(?:করো|করুন|করে\s*(?:দাও|দিন)|বানাও|চালাও|দেখো)/i;
  const reportedIssue = /\b(?:failed to fetch|not working|doesn'?t work|broken|crashed?|exception|kaj korche na|kaaj korche na|error (?:hocche|asche|docche))\b|কাজ (?:করছে না|হচ্ছে না)/i;
  const later = /^(?:after (?:this|the current task)(?:\s+(?:is done|finishes|ends))?[,\s]|once (?:this|the current task|you)\b.*\b(?:done|finish(?:es)?|complete(?:s)?)\b|(?:next|separate|another) task\b|(?:please )?(?:queue|save .+? for later)\b|(?:eta|eita|ei kaj(?:ta)?)\s+(?:shesh|sesh)\s+(?:hole|korle)\b|(?:এটা|এই কাজ(?:টা)?) শেষ হলে)|\b(?:for later|after (?:this|the current) task (?:finishes|ends)|pore\s+koro|pore\s+kore\s*dao)\s*[.!?]*$|পরে (?:করো|করে দাও)\s*[।!?]*$/i;
  const question = /^(?:why|what|how|when|where|which|who|is|are|does|do|did|have|has|was|were|should|could|can|would|kon|কোন)\s|^(?:tumi|apni|তুমি|আপনি)\s+(?:ki|কি|কী)\s+|^(?:please\s+)?(?:explain|tell me|can you explain)\b|^i\s+(?:need|want)\s+to\s+(?:know|understand)\b|\b(?:keno|kivabe|kibhabe|kokhon|kothay|konta|koyta|koto\s*dur|ki mone hoy|ki obostha|parbe ki)\b|\b(?:ki|kee)\s+(?:pass|fail|hobe|hoise|hoyeche|bujhso|dekhso)\b|\b(?:hoise|hoyeche|korso|korcho|dekhecho|ach[e]?|ase)\s+ki\b|(?:কেন|কীভাবে|কিভাবে|কখন|কোথায়|কোথায়|কোনটা|কয়টা|কত\s*দূর|কী মনে হয়|কি মনে হয়)|(?:কি|কী)\s+(?:হবে|হয়েছে|হয়েছে|দেখেছ|পাস|ফেল)|[?？]$/i;
  const resultQuestion = /^(?:tests?|build|deploy|run)\s+(?:(?:ki\s+)?(?:pass|fail)\s+(?:hoise|hoyeche|korse|korche)|(?:hoise|hoyeche)(?:\s+ki)?|(?:status|results?)\s*(?:please)?)\s*[?!.]*$/i;

  function hasActionRequest(text) {
    const clauses = text.split(/(?:[!?।\n;,]+|\.{2,}|\.\s+|\b(?:and then|then|and please|ki holo|ki hoise)\s+)/i);
    return clauses.some((part) => actionStart.test(part.trim())) || banglaAction.test(text);
  }

  function statusQuestionLanguage(prompt) {
    const text = prompt.trim().toLowerCase().replace(/[?!.।…]+$/, '').trim().replace(/\s+/g, ' ');
    const bn = text.replace(/^(?:vai|bhai|ভাই|ekhon|এখন)[ ,]+|[ ,]+(?:vai|bhai|ভাই|ekhon|এখন)$/g, '');
    if (/^(?:(?:ki|kee|ky) (?:korcho|korchho|korco|korso|korteso|holo|hlo|hoilo|hoise|hoyese|obostha|obosta)|(?:kaj )?koto ?dur|(?:কি|কী) (?:করছ|করছো|করতেছো|করতেছ|হলো|হল|হইলো|হয়েছে|হয়েছে|অবস্থা)|(?:কাজ )?কত ?দূর)$/.test(bn)) return 'bn';
    if (/^(?:what['’]s going on|what are you doing(?: (?:right )?now)?|what happened|any (?:updates?|progress)|current status|status update|done yet)$/.test(text)) return 'en';
    return '';
  }

  function isStandaloneQuestion(prompt) {
    const text = prompt.trim();
    return !!statusQuestionLanguage(text) || resultQuestion.test(text) || (question.test(text) && !hasActionRequest(text));
  }

  function classifyMidRunRequest(prompt, images = []) {
    const text = String(prompt || '').trim();
    if (later.test(text)) return 'queue';
    if (isStandaloneQuestion(text)) return 'inline';

    const request = text.replace(/^(?:(?:please|actually|also)[\s,]+|(?:can|could|would)\s+(?:you|we)\s+)+/i, '');
    if (/^(?:build|create|start|set up|implement|i\s+(?:need|want))\b.*\b(?:an?\s+)?(?:new|separate|unrelated)\s+(?:app|project|feature|site|website|service|task)\b/i.test(request)) return 'queue';
    const currentCorrection = /^(?:use|keep|switch to|stick with|prefer|instead|don['’]t|do not|avoid|skip|leave out)\b/i.test(request)
      || /^(?:actually|while you(?:'|’)re at it|for (?:this|the current) task|one more (?:thing|detail))\b/i.test(text)
      || (actionStart.test(request) && /^(?:\S+\s+){1,3}(?:it|this|the current|the existing|that)\b/i.test(request))
      || /^(?:eta|eita|oita|এটা|ওটা|এখানে)(?:\s|[,।])|\b(?:aro|age)\b.*\b(?:koro|kore dao|chai)\b|(?:আরও|আরো).*(?:করো|করে দাও|চাই)/i.test(request);
    const designDirection = designSubject.test(request) && (
      /^(?:i\s+(?:need|want|prefer)\b|(?:make|match|fix|restyle|redesign|polish|simplify)\s+)/i.test(request)
      || /\b(?:chai|lagbe|banao|koro|kore\s*dao)\b|(?:চাই|লাগবে|বানাও|করো)/i.test(request)
    );
    if (currentCorrection || designDirection) return 'steer';
    if (hasActionRequest(text) || reportedIssue.test(text) || images?.length) return 'queue';
    return 'steer';
  }

  const intent = { classifyMidRunRequest, isStandaloneQuestion, statusQuestionLanguage };
  if (typeof module === 'object' && module.exports) module.exports = intent;
  else window.MidRunIntent = intent;
})();
