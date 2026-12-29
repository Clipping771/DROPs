'use strict';

/** @param {{kind?: string, name?: string, action?: string, summary?: string, command?: string, dangerous?: boolean, reason?: string, isNew?: boolean, language?: string}} request */
function approvalCopy({ kind, name, action, summary, command, dangerous, reason, isNew, language } = {}) {
  const bn = language === 'bn';
  const say = (english, bengali) => bn ? bengali : english;
  let title = say('Let DROPs continue?', 'DROPs-কে কাজটি করতে দেবেন?');
  let description = say('Review what DROPs is asking to do.', 'DROPs কী করতে চায়, দেখে নিন।');
  if (kind === 'shell') {
    const simple = typeof command === 'string' && !/[\r\n|;&<>]/.test(command.trim());
    if (name === 'verify_build') {
      title = say('Run the project checks?', 'প্রজেক্ট যাচাই করতে দেবেন?');
      description = say('DROPs wants to run the checks configured for this project.', 'DROPs এই প্রজেক্টের জন্য নির্ধারিত যাচাইগুলো চালাতে চায়।');
    } else if (name === 'app' && action === 'launch') {
      title = say('Start the app for testing?', 'পরীক্ষার জন্য অ্যাপটি চালু করতে দেবেন?');
      description = say('DROPs wants to open the app you’re building with temporary app data.', 'DROPs আপনার তৈরি অ্যাপটি অস্থায়ী ডেটা দিয়ে চালু করতে চায়।');
    } else if (simple && /^(?:npm (?:run )?test|pnpm (?:run )?test|yarn test|node --test|pytest|cargo test|go test)\b/i.test(command.trim())) {
      title = say('Run the project tests?', 'প্রজেক্টের টেস্ট চালাতে দেবেন?');
      description = say('DROPs wants to run the project’s verification commands and read the results.', 'DROPs প্রজেক্টের যাচাইয়ের কমান্ড চালিয়ে ফলাফল দেখতে চায়।');
    } else if (simple && /^(?:npm run build|pnpm (?:run )?build|yarn build|cargo build|go build|dotnet build)\b/i.test(command.trim())) {
      title = say('Build the project?', 'প্রজেক্ট বিল্ড করতে দেবেন?');
      description = say('DROPs wants to run the build and check whether it succeeds.', 'DROPs বিল্ড চালিয়ে দেখতে চায় সেটি সফল হয় কি না।');
    } else {
      title = say('Run a command?', 'একটি কমান্ড চালাতে দেবেন?');
      description = say('DROPs wants to run a command in the open project. You can review the exact command before allowing it.', 'DROPs খোলা প্রজেক্টে একটি কমান্ড চালাতে চায়। অনুমতি দেওয়ার আগে কমান্ডটি দেখে নিতে পারেন।');
    }
  } else if (kind === 'edit') {
    if (name === 'delete_file') {
      title = say('Delete this file?', 'ফাইলটি মুছে ফেলতে দেবেন?');
      description = say('DROPs wants to remove the file shown below from the project.', 'DROPs নিচে দেখানো ফাইলটি প্রজেক্ট থেকে মুছে ফেলতে চায়।');
    } else if (name === 'move_file') {
      title = say('Move or rename this file?', 'ফাইলটি সরাতে বা নাম বদলাতে দেবেন?');
      description = say('DROPs wants to move the file to the new path shown below.', 'DROPs ফাইলটি নিচে দেখানো নতুন ঠিকানায় সরাতে চায়।');
    } else {
      title = isNew ? say('Create this file?', 'ফাইলটি তৈরি করতে দেবেন?') : say('Edit the project files?', 'প্রজেক্টের ফাইল বদলাতে দেবেন?');
      description = say('DROPs wants to save a change in the project.', 'DROPs প্রজেক্টে একটি পরিবর্তন সংরক্ষণ করতে চায়।');
    }
  } else if (kind === 'computer') {
    title = say('Allow this desktop action?', 'ডেস্কটপে এই কাজটি করতে দেবেন?');
    description = say('DROPs wants to interact with a desktop app. Check the app and the requested action.', 'DROPs একটি ডেস্কটপ অ্যাপে কাজ করতে চায়। অ্যাপের নাম আর কী করতে চায় দেখে নিন।');
  } else if (kind === 'fetch') {
    if (name === 'browser' && action === 'download') {
      title = say('Save this downloaded file?', 'ডাউনলোড করা ফাইলটি সংরক্ষণ করবেন?');
      description = say('DROPs wants to save the downloaded file (name and size shown below) into the project.', 'DROPs ডাউনলোড করা ফাইলটি (নাম ও আকার নিচে দেখানো হয়েছে) প্রজেক্টে সংরক্ষণ করতে চায়।');
    } else if (name === 'browser' && action === 'upload') {
      title = say('Upload files to this site?', 'এই সাইটে ফাইল আপলোড করতে দেবেন?');
      description = say('DROPs wants to upload the project files shown below. Check each file and the destination site.', 'DROPs নিচের প্রজেক্ট ফাইলগুলো আপলোড করতে চায়। প্রতিটি ফাইল ও সাইট দেখে নিন।');
    } else {
      title = say('Open this page?', 'এই পেজটি খুলতে দেবেন?');
      description = say('DROPs wants to open this address to read or check the page.', 'DROPs এই ঠিকানার পেজটি খুলে পড়তে বা পরীক্ষা করতে চায়।');
    }
  } else if (kind === 'search') {
    title = say('Search the web?', 'ওয়েবে খুঁজতে দেবেন?');
    description = say('DROPs will send the search terms below to a search provider.', 'DROPs নিচের শব্দগুলো দিয়ে ওয়েবে খুঁজবে।');
  } else if (kind === 'mcp') {
    title = say('Use a connected service?', 'সংযুক্ত সেবাটি ব্যবহার করতে দেবেন?');
    description = say('DROPs wants to use the connected service and action listed below.', 'DROPs নিচে দেখানো সংযুক্ত সেবা দিয়ে একটি কাজ করতে চায়।');
  } else if (kind === 'skill') {
    title = say('Add this skill from the web?', 'ওয়েব থেকে এই দক্ষতাটি যোগ করবেন?');
    description = say('A skill is written advice by someone else. DROPs will follow it in this and later chats. Commands still need your approval.', 'এটি অন্য কারও লেখা নির্দেশনা। DROPs এই চ্যাটে ও পরেও এটি মেনে চলবে। কমান্ড চালাতে আগের মতোই আপনার অনুমতি লাগবে।');
  } else if (kind === 'install') {
    title = say('Install this from the link?', 'লিংক থেকে এটি ইনস্টল করতে দেবেন?');
    description = say('It becomes part of DROPs in all chats until you remove it. Install only what you trust.', 'আপনি না সরানো পর্যন্ত এটি সব চ্যাটে DROPs-এর অংশ হয়ে থাকবে। শুধু বিশ্বস্ত জিনিস ইনস্টল করুন।');
  } else if (kind === 'schedule') {
    title = action === 'delete' ? say('Remove this scheduled task?', 'নির্ধারিত কাজটি সরাতে দেবেন?') : say('Schedule this task?', 'কাজটির সময় নির্ধারণ করতে দেবেন?');
    description = action === 'delete' ? say('This task will stop running on its schedule.', 'কাজটি আর নির্ধারিত সময়ে চলবে না।') : say('DROPs wants to set up this task to run automatically later.', 'DROPs কাজটি পরে নিজে থেকে চালানোর জন্য সময় নির্ধারণ করতে চায়।');
  } else if (kind === 'settings') {
    title = say('Change this setting?', 'সেটিংটি বদলাতে দেবেন?');
    description = say('DROPs wants to change one of its own settings. It counts for all chats.', 'DROPs নিজের একটি সেটিং বদলাতে চায়। এটি সব চ্যাটের জন্য।');
  } else if (kind === 'install_bit') {
    title = say('Install Bit in this project?', 'এই প্রজেক্টে Bit ইনস্টল করতে দেবেন?');
    description = say('DROPs wants to add Bit’s maintenance files and settings to the project.', 'DROPs প্রজেক্টে Bit-এর রক্ষণাবেক্ষণের ফাইল ও সেটিংস যোগ করতে চায়।');
  }

  let caution = '';
  if (dangerous && kind === 'skill') caution = say('Something in this skill looks unsafe. Read the warning below.', 'এই দক্ষতায় অনিরাপদ কিছু আছে বলে মনে হচ্ছে। নিচের সতর্কতাটি পড়ুন।');
  else if (dangerous) {
    caution = /outside the project folder/i.test(reason || '')
      ? say('This can change files outside the open project.', 'এতে খোলা প্রজেক্টের বাইরের ফাইলও বদলে যেতে পারে।')
      : say('This action can make changes that are hard to undo.', 'এই কাজটি করলে এমন পরিবর্তন হতে পারে যা ফেরানো কঠিন।');
  }
  return { title, description, caution, target: kind === 'shell' ? '' : String(summary || ''),
    details: command ? say('Show exact command', 'কমান্ডটি দেখুন') : say('Show details', 'বিস্তারিত দেখুন'),
    projectLabel: say('Project', 'প্রজেক্ট'), commandLabel: command ? say('Command', 'কমান্ড') : say('Details', 'বিস্তারিত'),
    allow: say('Allow', 'অনুমতি দিন'), deny: say('Deny', 'বাদ দিন'),
    notification: say('DROPs needs your approval', 'DROPs আপনার অনুমতি চায়') };
}

module.exports = { approvalCopy };
