// @ts-check
// Git & GitHub PR IPC handlers extracted from main.js.

function buildFallbackPrDraft({ status, readiness, commits, base }, git) {
  const latest = commits?.[0]?.subject || '';
  const files = readiness?.git?.changedFiles?.length ? readiness.git.changedFiles : (status?.files || []).map((f) => f.path);
  const title = latest || (files.length ? `Update ${files.slice(0, 3).join(', ')}${files.length > 3 ? ` (+${files.length - 3} more)` : ''}` : `Changes from ${status?.branch || 'feature'}`);
  const lines = ['## Summary'];
  if (commits?.length) {
    lines.push(...commits.slice(0, 6).map((c) => `- ${c.subject} (${c.hash})`));
  } else if (files.length) {
    lines.push(`- Updated ${files.length} file${files.length === 1 ? '' : 's'} (${files.slice(0, 8).join(', ')}${files.length > 8 ? ', …' : ''}).`);
  } else {
    lines.push(`- Merge \`${status?.branch || 'HEAD'}\` into \`${base}\`.`);
  }
  lines.push('', '## Verification', '- [ ] Reviewed diff & ran local checks');
  const isDefault = status?.branch === base || status?.branch === 'main' || status?.branch === 'master' || status?.branch === 'HEAD';
  return {
    title: title.slice(0, 72),
    body: lines.join('\n'),
    branch: isDefault ? git.slugifyBranch(title) : (status?.branch || git.slugifyBranch(title)),
    commitMessage: title.slice(0, 72),
    aiGenerated: false,
  };
}

function registerGitIpc({ handle, projectRoot, resolveInRoot, git, providers, resolveUtilityModel, deps, shell, confirmNative = null }) {
  handle('git:status', (root) => { try { return git.status(projectRoot(root)); } catch (e) { return { isRepo: false, error: e.message }; } });
  handle('git:versions', (root, rel) => { const r = projectRoot(root); resolveInRoot(r, rel); return git.fileVersions(r, rel); });
  handle('git:log', (root) => { try { return git.log(projectRoot(root)); } catch { return []; } });
  handle('git:init', (root) => git.init(projectRoot(root)));
  handle('git:stage', async (root, rel) => { const r = projectRoot(root); if (rel) resolveInRoot(r, rel); try { await git.stage(r, rel); return { ok: true }; } catch (e) { return { error: (e.stderr || e.message).trim().slice(0, 500) }; } });
  handle('git:unstage', async (root, rel) => { const r = projectRoot(root); if (rel) resolveInRoot(r, rel); try { await git.unstage(r, rel); return { ok: true }; } catch (e) { return { error: (e.stderr || e.message).trim().slice(0, 500) }; } });
  handle('git:discard', async (root, rel) => { const r = projectRoot(root); resolveInRoot(r, rel); try { await git.discard(r, rel); return { ok: true }; } catch (e) { return { error: (e.stderr || e.message).trim().slice(0, 500) }; } });
  handle('git:branches', async (root) => { try { return await git.branches(projectRoot(root)); } catch { return { current: 'HEAD', local: [] }; } });
  handle('git:checkout', async (root, branch, create = false) => { try { return { ok: true, status: await git.checkout(projectRoot(root), branch, create) }; } catch (e) { return { error: (e.stderr || e.message).trim().slice(0, 500) }; } });
  handle('git:commit', async (root, message) => { try { return { ok: true, summary: await git.commit(projectRoot(root), message) }; } catch (e) { return { error: (e.stderr || e.message).trim().slice(0, 500) }; } });
  handle('git:message', async (root, model) => {
    const useModel = await resolveUtilityModel(model);
    try {
      const diff = await git.diffText(projectRoot(root));
      if (!diff.trim()) return { error: 'No changes to describe.' };
      const text = await providers.completeEconomy({
        model: useModel, deps, activity: 'Commit message',
        system: 'You write git commit messages. Output ONLY the message: a concise imperative subject line (max 72 chars), a blank line, then 1-5 short bullet points explaining what changed and why. No code fences.',
        prompt: `Write a commit message for this diff:\n\n${diff}`,
      });
      return { message: text.replace(/^```\w*\n?|```$/g, '').trim() };
    } catch (e) { return { error: providers.friendlyError(e, useModel).message }; }
  });
  handle('git:push', async (root) => {
    const r = projectRoot(root);
    if (confirmNative && !await confirmNative('Push commits to remote repository?', r, 'Push')) {
      return { error: 'Git push was not approved.' };
    }
    try { return await git.push(r); }
    catch (e) { return { error: (e.stderr || e.message).trim().slice(0, 500) }; }
  });
  handle('git:setIdentity', async (root, { name = '', email = '' } = {}) => {
    const r = projectRoot(root);
    const n = String(name || '').trim().slice(0, 120);
    const em = String(email || '').trim().slice(0, 160);
    if (!n || !em) return { error: 'Name and email are required.' };
    try {
      await git.git(r, ['config', 'user.name', n]);
      await git.git(r, ['config', 'user.email', em]);
      return { ok: true };
    } catch (e) { return { error: e.stderr || e.message || 'Could not set Git identity.' }; }
  });
  handle('git:setRemote', async (root, url) => {
    const r = projectRoot(root);
    const u = String(url || '').trim();
    if (!/^https:\/\/\S+$|^git@[\w.-]+:\S+$/.test(u)) return { error: 'Enter a valid https:// or git@ repository URL.' };
    if (confirmNative && !await confirmNative('Set Git remote "origin"?', `${r}\n${u}`, 'Set Remote')) {
      return { error: 'Setting remote was not approved.' };
    }
    try {
      const existing = (await git.git(r, ['remote'])).split(/\r?\n/).filter(Boolean);
      await git.git(r, ['remote', existing.includes('origin') ? 'set-url' : 'add', 'origin', u]);
      return { ok: true };
    } catch (e) { return { error: e.stderr || e.message || 'Could not set remote.' }; }
  });
  handle('app:openExternal', async (url) => {
    const u = String(url || '').trim();
    if (!/^https?:\/\//i.test(u)) return { error: 'Only http(s) URLs can be opened externally.' };
    await shell.openExternal(u);
    return { ok: true };
  });

  handle('git:prContext', async (root, model) => {
    try {
      const r = projectRoot(root);
      const ship = require('./ship');
      const [st, base, brInfo, commits, readiness] = await Promise.all([
        git.status(r),
        git.defaultBranch(r),
        git.branches(r),
        git.log(r, 10),
        ship.evaluateShipReadiness(r, { includeCi: true }),
      ]);
      const fallback = buildFallbackPrDraft({ status: st, readiness, commits, base }, git);
      let draft = fallback;
      const diffCtx = await git.prDiffContext(r, base);
      if (diffCtx.trim()) {
        const useModel = await resolveUtilityModel(model).catch(() => null);
        if (useModel) {
          try {
            const raw = await providers.complete({
              model: useModel, deps,
              system: 'You are a senior engineer preparing a GitHub Pull Request. Respond with ONLY valid JSON (no markdown fences) with keys: "title" (imperative <= 72 chars), "branch" (kebab-case like feat/short-slug), "commitMessage" (concise subject <= 72 chars), "body" (concise markdown with "## Summary" bullets and "## Verification" checklist).',
              prompt: `Base branch: ${base}\nCurrent branch: ${st.branch}\nChanged files (+${readiness.git.additions}/-${readiness.git.deletions}): ${readiness.git.changedFiles.slice(0, 20).join(', ')}\n\nContext:\n${diffCtx}`,
            });
            const cleaned = raw.replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
            const parsed = JSON.parse(cleaned);
            const isDefault = st.branch === base || st.branch === 'main' || st.branch === 'master' || st.branch === 'HEAD';
            draft = {
              title: String(parsed.title || fallback.title).trim().slice(0, 72),
              body: String(parsed.body || fallback.body).trim(),
              branch: isDefault ? (String(parsed.branch || '').trim() || fallback.branch) : st.branch,
              commitMessage: String(parsed.commitMessage || parsed.title || fallback.commitMessage).trim().slice(0, 72),
              aiGenerated: true,
            };
          } catch { /* keep deterministic fallback */ }
        }
      }
      return { ok: true, status: st, defaultBranch: base, branches: brInfo, readiness, draft };
    } catch (e) {
      return { error: (e.stderr || e.message).trim().slice(0, 500) };
    }
  });

  handle('git:oneClickPr', async (root, opts = {}) => {
    try {
      const r = projectRoot(root);
      if (confirmNative && !await confirmNative('Create and push GitHub Pull Request?', `${r}\nBase: ${opts.base || 'default'}`, 'Create PR')) {
        return { error: 'Pull request creation was not approved.' };
      }
      const ship = require('./ship');
      const readiness = await ship.evaluateShipReadiness(r, { includeCi: true, baseRef: opts.base });

      const hardBlockers = [];
      if (!readiness.git.isRepo) hardBlockers.push('Project folder is not a Git repository.');
      if (readiness.git.conflictFiles.length) hardBlockers.push(`Unmerged git conflict(s): ${readiness.git.conflictFiles.slice(0, 5).join(', ')}`);
      if (readiness.git.markerFiles.length) hardBlockers.push(`Conflict markers found in: ${readiness.git.markerFiles.slice(0, 5).join(', ')}`);
      const secBlockers = (readiness.securityFindings || []).filter((f) => f.severity === 'high');
      if (secBlockers.length) hardBlockers.push(`High-severity security finding(s): ${secBlockers.slice(0, 3).map((f) => f.where).join(', ')}`);
      if (hardBlockers.length) return { error: hardBlockers.join(' '), blockers: hardBlockers };

      if (!readiness.ci.ghAvailable) {
        return { error: 'GitHub CLI (`gh`) is not installed. Install it via `winget install GitHub.cli` and run `gh auth login`.', needsGhInstall: true };
      }
      if (!readiness.ci.authenticated) {
        return { error: 'GitHub CLI is not signed in. Run `gh auth login` in the Terminal first.', needsGhAuth: true };
      }

      let st = await git.status(r);
      const base = String(opts.base || await git.defaultBranch(r)).trim();
      let committed = false;
      let pushed = false;

      if (readiness.ci.hasPr && readiness.ci.pr && !opts.forceNew) {
        if ((st.files || []).length && opts.autoCommit !== false) {
          const msg = String(opts.commitMessage || opts.title || 'Update pull request').trim();
          await git.commit(r, msg);
          committed = true;
          st = await git.status(r);
        }
        if (committed || st.ahead > 0 || !st.upstream) {
          await git.push(r, { branch: st.branch, setUpstream: !st.upstream });
          pushed = true;
        }
        return { ok: true, existing: true, pr: readiness.ci.pr, url: readiness.ci.pr.url, number: readiness.ci.pr.number, branch: st.branch, base, committed, pushed };
      }

      const isDefaultBranch = st.branch === base || st.branch === 'main' || st.branch === 'master' || st.branch === 'HEAD';
      let targetBranch = st.branch;
      if (isDefaultBranch) {
        let candidate = String(opts.branch || '').trim() || git.slugifyBranch(opts.title || 'changes');
        const brInfo = await git.branches(r);
        if ((brInfo.local || []).includes(candidate)) {
          candidate = `${candidate}-${Date.now().toString(36).slice(-4)}`;
        }
        st = await git.checkout(r, candidate, true);
        targetBranch = st.branch;
      }

      if ((st.files || []).length) {
        const msg = String(opts.commitMessage || opts.title || `Update ${targetBranch}`).trim();
        await git.commit(r, msg);
        committed = true;
        st = await git.status(r);
      }

      await git.push(r, { branch: targetBranch, setUpstream: true });
      pushed = true;

      const title = String(opts.title || targetBranch).trim().slice(0, 72);
      const body = String(opts.body || '').trim();
      const pr = await git.createPullRequest(r, { title, body, base, head: targetBranch, draft: !!opts.draft });
      return { ok: true, existing: false, url: pr.url, number: pr.number, branch: targetBranch, base, committed, pushed };
    } catch (e) {
      return { error: (e.stderr || e.message).trim().slice(0, 600) };
    }
  });
}

module.exports = { registerGitIpc };
