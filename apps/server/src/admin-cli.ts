/**
 * Terminal command for SERVER PORTAL users (run by deploy/admin.sh, on the Mac):
 *
 *   create <name> [owner|admin|viewer]   add a portal user (the first must be an owner)
 *   reset  <name>                        set a new password (signs them out everywhere)
 *   list                                 show portal users
 *
 * The password is asked for without echo, twice. PM_ADMIN_PASSWORD skips the
 * prompt (scripts, tests). Uses the same database and rules as the portal.
 */
import { createInterface } from "node:readline";
import { PortalRoleSchema } from "@pm/shared";
import { loadConfig } from "./config.ts";
import { buildContainer } from "./container.ts";
import { PortalError } from "./application/portal/portal.ts";

function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const out = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WriteStream };
    let asked = false;
    out._writeToOutput = (s: string) => {
      if (!asked) {
        process.stdout.write(s);
        asked = true;
      } // typed characters are not shown
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer);
    });
  });
}

async function password(): Promise<string> {
  if (process.env.PM_ADMIN_PASSWORD) return process.env.PM_ADMIN_PASSWORD;
  if (!process.stdin.isTTY) throw new PortalError(400, "No terminal to ask for a password (set PM_ADMIN_PASSWORD)");
  const a = await askHidden("Password (at least 10 characters): ");
  const b = await askHidden("Same password again: ");
  if (a !== b) throw new PortalError(400, "The two passwords are different");
  return a;
}

const USAGE = "usage: admin-cli create <name> [owner|admin|viewer] | reset <name> | list";

async function main(argv: string[]) {
  const [cmd, name, roleArg] = argv;
  const container = buildContainer(loadConfig());
  const { portal } = container;
  try {
    if (cmd === "create" && name) {
      const role = PortalRoleSchema.safeParse(roleArg ?? "owner");
      if (!role.success) throw new PortalError(400, "Role must be owner, admin or viewer");
      const u = await portal.createFromTerminal({ username: name, role: role.data, password: await password() });
      console.log(`✓ portal user ${u.username} (${u.role}) created`);
    } else if (cmd === "reset" && name) {
      await portal.resetFromTerminal(name, await password());
      console.log(`✓ new password set for ${name.toLowerCase()} (signed out everywhere)`);
    } else if (cmd === "list") {
      const users = await portal.listFromTerminal();
      if (users.length === 0) console.log("no portal users yet: deploy/admin.sh create <name>");
      for (const u of users) console.log(`${u.username.padEnd(20)} ${u.role.padEnd(7)}${u.mustChangePassword ? "  (temporary password)" : ""}`);
    } else {
      console.error(USAGE);
      return 2;
    }
    return 0;
  } catch (err) {
    console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  } finally {
    container.close();
  }
}

process.exitCode = await main(process.argv.slice(2));
