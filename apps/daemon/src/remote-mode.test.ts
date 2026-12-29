import { expect, test } from "bun:test";
import { RemoteModeError, TailscaleServeController, type CommandRunner } from "./remote-mode";

function fakeRunner(options: { fail?: () => boolean } = {}) {
  const calls: string[][] = [];
  const runner: CommandRunner = {
    async run(command, args) {
      calls.push([command, ...args]);
      const fail = options.fail?.() ?? false;
      return {
        exitCode: fail ? 1 : 0,
        stdout: fail ? "" : "ok",
        stderr: fail ? "no tailscale" : "",
      };
    },
  };
  return { runner, calls };
}

test("enable runs tailscale serve, disable runs reset, failure stays off", async () => {
  let fail = false;
  const { runner, calls } = fakeRunner({ fail: () => fail });
  const ctrl = new TailscaleServeController(runner, 4788);
  expect(ctrl.enabled).toBe(false);

  await ctrl.setEnabled(true);
  expect(calls[0]).toEqual(["tailscale", "serve", "--bg", "http://127.0.0.1:4788"]);
  expect(ctrl.enabled).toBe(true);

  await ctrl.setEnabled(true);
  expect(calls).toHaveLength(1);

  await ctrl.setEnabled(false);
  expect(calls[1]).toEqual(["tailscale", "serve", "reset"]);
  expect(ctrl.enabled).toBe(false);

  await ctrl.setEnabled(false);
  expect(calls).toHaveLength(2);

  fail = true;
  await expect(ctrl.setEnabled(true)).rejects.toBeInstanceOf(RemoteModeError);
  expect(ctrl.enabled).toBe(false);
});

test("first disable reconciles stale serve state, later disables are no-op", async () => {
  const { runner, calls } = fakeRunner();
  const ctrl = new TailscaleServeController(runner, 4788);
  expect(ctrl.enabled).toBe(false);
  await ctrl.setEnabled(false);
  expect(calls).toEqual([["tailscale", "serve", "reset"]]);
  await ctrl.setEnabled(false);
  expect(calls).toHaveLength(1);
  expect(ctrl.enabled).toBe(false);
});

test("custom bin is used and runner exceptions surface as RemoteModeError", async () => {
  const calls: string[][] = [];
  const ctrl = new TailscaleServeController(
    {
      async run(command, args) {
        calls.push([command, ...args]);
        throw new Error("spawn failed");
      },
    },
    5000,
    "/opt/homebrew/bin/tailscale",
  );
  await expect(ctrl.setEnabled(true)).rejects.toBeInstanceOf(RemoteModeError);
  expect(calls).toEqual([["/opt/homebrew/bin/tailscale", "serve", "--bg", "http://127.0.0.1:5000"]]);
  expect(ctrl.enabled).toBe(false);
});
