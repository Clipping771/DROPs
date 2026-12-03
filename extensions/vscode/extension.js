const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

async function run(verification) {
  if (!vscode.workspace.isTrusted) return;
  const folders = vscode.workspace.workspaceFolders || [];
  const active = vscode.window.activeTextEditor?.document.uri;
  const activeFolder = active && vscode.workspace.getWorkspaceFolder(active);
  const folder = activeFolder || (folders.length === 1 ? folders[0]
    : folders.length > 1 ? await vscode.window.showWorkspaceFolderPick() : null);
  if (!folder) {
    if (!folders.length) vscode.window.showInformationMessage('Open a workspace folder to run DROPs.');
    return;
  }
  const settings = vscode.workspace.getConfiguration('drops');
  const cli = settings.get('cliPath', '');
  if (!path.isAbsolute(cli) || !fs.statSync(cli, { throwIfNoEntry: false })?.isFile()) {
    const choice = await vscode.window.showErrorMessage('Set DROPs: Cli Path to src/cli.js in your DROPs checkout.', 'Open Settings');
    if (choice) await vscode.commands.executeCommand('workbench.action.openSettings', 'drops.cliPath');
    return;
  }
  const args = [cli, '--project', folder.uri.fsPath];
  if (verification) {
    args.push('--verify');
    if (activeFolder && active?.scheme === 'file') args.push('--file', path.relative(folder.uri.fsPath, active.fsPath));
  } else {
    const prompt = (await vscode.window.showInputBox({ prompt: 'What should DROPs do?' }))?.trim();
    if (!prompt) return;
    args.push('--mode', 'ask', '--require-verification', '--', prompt);
  }
  const action = verification ? 'Verify workspace' : 'Run task';
  const execution = new vscode.ProcessExecution(settings.get('nodePath', 'node'), args, { cwd: folder.uri.fsPath });
  const task = new vscode.Task({ type: 'drops', action }, folder, action, 'DROPs', execution, []);
  task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, focus: true };
  await vscode.tasks.executeTask(task);
}

function activate(context) {
  for (const [command, verification] of [['drops.runTask', false], ['drops.verify', true]]) {
    context.subscriptions.push(vscode.commands.registerCommand(command, async () => {
      try { await run(verification); }
      catch (error) { vscode.window.showErrorMessage(`DROPs: ${error.message}`); }
    }));
  }
}

module.exports = { activate };
