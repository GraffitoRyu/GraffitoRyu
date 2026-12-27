// LaunchAgent for a daily job: it starts at the given time and every hour after it until the end of the day.
// The job itself (daily-run.mjs) stops at once when the day is already done.
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const xml = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function launchAgentPlist({ label, args, logFile, hour, minute, pathEnv }) {
  const hours = Array.from({ length: 24 - hour }, (_, index) => hour + index);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${xml(label)}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((arg) => `    <string>${xml(arg)}</string>`).join('\n')}
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${xml(pathEnv)}</string></dict>
  <key>StartCalendarInterval</key>
  <array>
${hours.map((each) => `    <dict><key>Hour</key><integer>${each}</integer><key>Minute</key><integer>${minute}</integer></dict>`).join('\n')}
  </array>
  <key>StandardOutPath</key><string>${xml(logFile)}</string>
  <key>StandardErrorPath</key><string>${xml(logFile)}</string>
</dict>
</plist>
`;
}

// PATH for a job: node, git, and any other named tool it calls, then the system folders.
export async function jobPath(tools) {
  const dirs = [path.dirname(process.execPath)];
  for (const tool of tools) dirs.push(path.dirname((await run('/usr/bin/which', [tool], { encoding: 'utf8' })).stdout.trim()));
  return [...new Set([...dirs, '/usr/bin', '/bin', '/usr/sbin', '/sbin'])].join(':');
}

export async function installLaunchAgent(label, plist) {
  const file = path.join(os.homedir(), 'Library/LaunchAgents', `${label}.plist`);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, plist, { mode: 0o644 });
  const domain = `gui/${process.getuid()}`;
  await run('launchctl', ['bootout', `${domain}/${label}`]).catch(() => {});
  await run('launchctl', ['bootstrap', domain, file]);
}
