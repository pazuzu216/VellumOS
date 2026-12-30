#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const readline = require('readline/promises');
const { Writable } = require('stream');

const repoRoot = path.resolve(__dirname, '..');
const defaultConfigPath = path.join(repoRoot, 'packages', 'server', 'config.json');
const exampleConfigPath = path.join(repoRoot, 'packages', 'server', 'config.example.json');

function parseArgs(argv) {
  const result = {};
  for (const argument of argv) {
    if (argument === '--non-interactive') {
      result.nonInteractive = true;
      continue;
    }
    if (argument === '--help' || argument === '-h') {
      result.help = true;
      continue;
    }
    const match = argument.match(/^--([a-z0-9-]+)=(.*)$/i);
    if (!match) throw new Error(`Unknown argument: ${argument}`);
    result[match[1]] = match[2];
  }
  return result;
}

function normalizeProfile(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (normalized === '1' || normalized === 'vtt') return 'vtt';
  if (
    normalized === '2'
    || normalized === 'general'
    || normalized === 'desktop'
    || normalized === 'non-vtt'
  ) {
    return 'general';
  }
  return '';
}

function parsePort(value, label) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`${label} must be an integer from 1 to 65535.`);
  }
  return parsed;
}

function readJson(filePath) {
  const source = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  const parsed = JSON.parse(source);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${filePath} must contain a JSON object.`);
  }
  return parsed;
}

function timestampForFileName() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function writeConfigSafely(configPath, config, hadExistingConfig) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const tempPath = `${configPath}.setup-${process.pid}-${Date.now()}.tmp`;
  const previousPath = `${configPath}.setup-${process.pid}-${Date.now()}.previous`;
  const backupPath = `${configPath}.bak-${timestampForFileName()}`;
  fs.writeFileSync(tempPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');

  let movedExisting = false;
  try {
    if (hadExistingConfig) {
      fs.copyFileSync(configPath, backupPath, fs.constants.COPYFILE_EXCL);
      fs.renameSync(configPath, previousPath);
      movedExisting = true;
    }
    fs.renameSync(tempPath, configPath);
    if (movedExisting) fs.rmSync(previousPath, { force: true });
    return hadExistingConfig ? backupPath : '';
  } catch (error) {
    try {
      fs.rmSync(tempPath, { force: true });
      if (movedExisting && !fs.existsSync(configPath) && fs.existsSync(previousPath)) {
        fs.renameSync(previousPath, configPath);
      }
    } catch (_) {
      // Preserve the original error; recovery is best effort.
    }
    throw error;
  }
}

async function askProfile(rl, currentProfile) {
  console.log('');
  console.log('Deployment profile:');
  console.log('  1. VTT - game lobby, dice, Maps and tabletop apps');
  console.log('  2. General VellumOS - neutral desktop, files, media, rooms and apps');
  const currentChoice = currentProfile === 'general' ? '2' : '1';
  const answer = await rl.question(`Choose profile [${currentChoice}]: `);
  const profile = normalizeProfile(answer || currentChoice);
  if (!profile) throw new Error('Choose 1 (VTT) or 2 (General VellumOS).');
  return profile;
}

async function askPort(rl, label, currentValue) {
  const answer = await rl.question(`${label} [${currentValue}]: `);
  return parsePort(answer || currentValue, label);
}

function printHelp() {
  console.log(`TSim setup

Usage:
  setup-tsim.cmd
  node scripts/setup-tsim.cjs --profile=general

Options:
  --profile=vtt|general
  --player-port=8081
  --gm-port=8082
  --default-gm-name=SL
  --network=local|lan|caddy|custom
  --player-host=IP --admin-host=IP
  --player-url=https://example.org --admin-url=https://admin.example.org
  --watchdog=yes|no --caddy=external|managed --caddy-exe=path
  --migrate-to=empty-private-directory
  --gm-password-env=VARIABLE_NAME
  --config=path
  --non-interactive
`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const configPath = path.resolve(args.config || defaultConfigPath);
  const hadExistingConfig = fs.existsSync(configPath);
  const config = hadExistingConfig ? readJson(configPath) : readJson(exampleConfigPath);
  const install = require('./windows-host.cjs');
  if (args['migrate-to']) {
    if (!hadExistingConfig) throw Error('No previous installation');
    if (!args.nonInteractive) {
      const rl = readline.createInterface({input:process.stdin,output:process.stdout});
      try {
        console.log('Offline migration. Recommended: local (127.0.0.1).');
        args.network = (await rl.question('Enter local, lan, caddy or custom (required): ')).trim();
        if (!args.network) throw Error('Network choice required');
        await install.chooseNetwork(args, {...config}, rl);
      } finally { rl.close(); }
    }
    return install.migrate(configPath, config, args['migrate-to'],args);
  }
  if (args['gm-password'] !== undefined) throw Error('Use --gm-password-env instead of a command-line password');
  const existing = hadExistingConfig && config.accountStore === true;
  if (hadExistingConfig && !existing) throw Error('Legacy installation: stop the server and run Upgrade.cmd first.');
  if (existing && args['gm-password-env']) throw Error('Use account management to change a password.');
  const currentProfile = normalizeProfile(config.deploymentProfile) || 'vtt';
  if (args.menu) {
    if (!existing || !config.network) throw Error('Complete installation or migration first');
    const rl = readline.createInterface({ input:process.stdin,output:process.stdout });
    try {
      console.log('1 Profile\n2 Network and ports\n3 Caddy\n4 Watchdog\n5 Check installation (offline)\n6 Show current\n7 Exit');
      const action = (await rl.question('Choose [7]: ')).trim() || '7';
      const n = config.network;
      if (action === '7') return;
      if (action === '6') {
        console.log({profile:currentProfile,mode:n.mode,player:n.playerHost+':'+config.playerPort,
          admin:n.adminHost+':'+config.gmPort,watchdog:n.watchdog,caddy:n.caddy,
          playerUrl:n.playerUrl,adminUrl:n.adminUrl});
        return;
      }
      if (action === '5') {
        await install.offline(config);
        install.account(configPath,config,true);
        for (const f of ['node_modules/ts-node','packages/server/dist/packages/server/src/index.js'])
          fs.accessSync(path.join(repoRoot,f));
        if (n.caddy === 'managed') install.validate(n,path.join(path.dirname(configPath),'.tsim-private'));
        console.log('Accounts, build, dependencies and backend ports OK');
        return;
      }
      if (action === '1' || action === '4') {
        await install.offline(config);
        install.account(configPath,config,true);
        if (action === '1') config.deploymentProfile = await askProfile(rl,currentProfile);
        else {
          const value = (await rl.question('Automatic restart (yes/no): ')).trim();
          if (!['yes','no'].includes(value)) throw Error('Expected yes or no');
          n.watchdog = value === 'yes';
        }
        console.log('Previous configuration:',writeConfigSafely(configPath,config,true));
        return;
      }
      if (!['2','3'].includes(action)) throw Error('Unknown selection');
      args.profile = currentProfile;
      args.watchdog = n.watchdog ? 'yes' : 'no';
      if (action === '3') args.network = 'caddy';
    } finally { rl.close(); }
  }
  if (existing) await install.offline(config);
  let profile = normalizeProfile(args.profile);
  if (args.profile !== undefined && !profile) {
    throw new Error('--profile must be vtt or general.');
  }

  let rl;
  try {
    if (!args.nonInteractive) {
      rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      console.log(`TSim setup (${hadExistingConfig ? 'updating existing configuration' : 'new configuration'})`);
      profile = profile || await askProfile(rl, currentProfile);
      await install.chooseNetwork(args, config, rl);
      if (args['player-port'] === undefined) {
        config.playerPort = await askPort(rl, 'Player port', Number(config.playerPort) || 8081);
      }
      if (args['gm-port'] === undefined) {
        config.gmPort = await askPort(rl, 'Administrator port', Number(config.gmPort) || 8082);
      }
    }
  } finally {
    if (rl) rl.close();
  }

  profile = profile || currentProfile;
  config.deploymentProfile = profile;
  if (args['player-port'] !== undefined) {
    config.playerPort = parsePort(args['player-port'], 'Player port');
  }
  if (args['gm-port'] !== undefined) {
    config.gmPort = parsePort(args['gm-port'], 'Administrator port');
  }
  if (args['default-gm-name'] !== undefined) {
    const name = String(args['default-gm-name']).trim();
    if (!name) throw new Error('--default-gm-name cannot be empty.');
    config.defaultGmName = name;
  }
  delete config.gmPassword;
  if (args['gm-password-env'] !== undefined) {
    if (args['gm-password'] !== undefined) throw new Error('Choose --gm-password or --gm-password-env, not both.');
    const name = String(args['gm-password-env']);
    if (!/^[A-Z_][A-Z0-9_]*$/i.test(name) || !process.env[name]) throw new Error('The administrator password environment variable is missing or empty.');
    config.gmPassword = process.env[name];
  }
  const invalidPassword = value => typeof value !== 'string' || !value.trim() || /^(?:admin$|changeme|change-this)/i.test(value.trim());
  const needsPrivatePassword = !existing && invalidPassword(config.gmPassword);
  if (needsPrivatePassword) {
    if (args.nonInteractive || !process.stdin.isTTY) throw new Error('A private administrator password is required. Use --gm-password-env=VARIABLE_NAME for unattended setup.');
    const silent = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
    const passwordInput = readline.createInterface({ input: process.stdin, output: silent, terminal: true });
    try {
      process.stdout.write('New administrator password (at least 12 characters): ');
      const password = await passwordInput.question(''); process.stdout.write('\n');
      process.stdout.write('Confirm administrator password: ');
      const confirm = await passwordInput.question(''); process.stdout.write('\n');
      if (password !== confirm) throw new Error('Administrator passwords do not match.');
      config.gmPassword = password;
    } finally { passwordInput.close(); }
  }
  if ((!hadExistingConfig || needsPrivatePassword || args['gm-password'] !== undefined || args['gm-password-env'] !== undefined) && String(config.gmPassword).length < 12) {
    throw new Error('A new administrator password must contain at least 12 characters.');
  }

  if (!existing && invalidPassword(config.gmPassword)) throw new Error('A private administrator password is required.');
  await install.network(args, config, configPath);
  install.account(configPath, config, existing);
  delete config.gmPassword;
  const backupPath = writeConfigSafely(configPath, config, hadExistingConfig);
  console.log('');
  console.log(`Configuration written: ${configPath}`);
  console.log(`Deployment profile: ${profile}`);
  console.log(`Player port: ${config.playerPort}`);
  console.log(`Administrator port: ${config.gmPort}`);
  if (backupPath) console.log(`Previous configuration: ${backupPath}`);
  console.log('Restart TSim to apply the profile.');
}

main().catch((error) => {
  console.error(`TSim setup failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
