const namespace = "difftutor";
const settingsFor = vscode => vscode.workspace.getConfiguration(namespace);

async function migrateSettings(vscode, context) {
  const flag = "difftutor.settingsMigrated";
  if (context.globalState.get(flag)) return;
  // Only copy explicit user values for settings we still expose. In particular,
  // never promote a repository's CLI path or API endpoint to a user setting.
  const legacy = vscode.workspace.getConfiguration("gitDiffExplainer");
  const keys = ["provider", "codexPath", "codexModel", "timeoutSeconds", "baseUrl", "model",
    "outputLanguage", "showOnlyInDiffEditor", "readingMode", "contextWindowTokens"];
  // Copy the endpoint/model before enabling the corresponding provider.
  for (const key of [...keys.filter(k => k !== "provider"), "provider"]) {
    const value = legacy.inspect(key)?.globalValue;
    if (value === undefined) continue;
    const current = settingsFor(vscode);
    if (current.inspect(key)?.globalValue === undefined) {
      await current.update(key, value, vscode.ConfigurationTarget.Global);
    }
  }
  await context.globalState.update(flag, true);
}

module.exports = { namespace, settingsFor, migrateSettings };
