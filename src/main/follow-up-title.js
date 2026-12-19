'use strict';

const { createHash } = require('node:crypto');

function followUpRequestKey(text) {
  return createHash('sha256').update(String(text || '').trim().toLowerCase().replace(/[.!?।]+$/, '').replace(/\s+/g, ' ')).digest('hex');
}

function followUpTitle(text, language) {
  const bn = language === 'bn';
  const title = text.trim().replace(/\s+/g, ' ').replace(/[.!?।]+$/, '');
  const say = (english, bangla) => bn ? bangla : english;
  if (/\b(?:hover|mouse pointer|cursor)\b|(?:মাউস|কার্সর|হোভার)/i.test(title) &&
      /\b(?:white|sada|shada|contrast|invisible)\b|(?:সাদা|কনট্রাস্ট)/i.test(title)) {
    return say('Fix hover and cursor contrast', 'হোভার ও কার্সরের কনট্রাস্ট ঠিক করুন');
  }
  if (/\bimage (?:generat\w*|creation)\b|(?:ছবি তৈরি|ইমেজ জেনারেট)/i.test(title)) {
    if (/\b(?:free|no-cost)\b|(?:বিনামূল্যে|ফ্রি)/i.test(title)) return say('Add free AI image generation', 'বিনামূল্যে AI দিয়ে ছবি তৈরির সুবিধা যোগ করুন');
    return say('Update AI image generation', 'AI দিয়ে ছবি তৈরির সুবিধা আপডেট করুন');
  }
  if (/\b(?:add|include)\b|(?:যোগ করো|যোগ করুন)/i.test(title)) {
    const explicit = title.match(/^(?:please\s+)?(?:add|include)\s+(.{3,55})$/i)?.[1];
    if (explicit && !/^(?:it|this|that|the same|the missing feature|what I)\b/i.test(explicit) && !/\b(?:if|unless|please|koro|dao)\b/i.test(explicit)) return `Add ${explicit}`;
    return /\b(?:if missing|na thakle|if it isn['’]t there)\b|না থাকলে/i.test(title)
      ? say('Add requested feature if missing', 'না থাকলে অনুরোধের ফিচারটি যোগ করুন')
      : say('Add the requested feature', 'অনুরোধের ফিচারটি যোগ করুন');
  }
  if (/\b(?:restyle|redesign|theme|layout)\b|(?:থিম|লেআউট)/i.test(title)) return say('Update the design', 'ডিজাইন আপডেট করুন');
  if (/\b(?:fix|repair|debug|bug|not working|kaj kore na)\b|(?:কাজ করে না|ঠিক করো)/i.test(title)) return say('Investigate and fix the reported issue', 'জানানো সমস্যাটি খুঁজে ঠিক করুন');
  // The user's own words say more than any label that would fit every message.
  const words = title.length > 60 ? title.slice(0, 60).replace(/\s+\S*$/, '') + '…' : title;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

module.exports = { followUpRequestKey, followUpTitle };
