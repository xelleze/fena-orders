# Patches

Dependency patches applied by Bun on install (`patchedDependencies` in the root `package.json`).
Each one is a stopgap until upstream ships the fix. Remove it as soon as a release includes it.

## `@base-ui%2Freact@1.9.0.patch`

**Bug:** [mui/base-ui#4986](https://github.com/mui/base-ui/issues/4986). The toast manager from
`Toast.createToastManager()` drops `add`, `close`, `update` and `promise` calls made while no
`Toast.Provider` is subscribed. Ours subscribes in an effect when `<Toaster />` mounts, so a toast
from a route loader on a fresh page load is lost.

**Patch:** a backport of [mui/base-ui#5950](https://github.com/mui/base-ui/pull/5950) (open, not
yet released as of 1.9.0), applied to `toast/createToastManager.js` and `.mjs`. Calls made while no
provider is subscribed are queued and replayed in order to the next subscriber. It also includes
the fix from the [maintainer review](https://github.com/mui/base-ui/pull/5950#issuecomment-6116498356)
for a replay that throws: unsubscribe and keep the events that weren't replayed.

The review's other open point, that queued calls replay however old they are, doesn't affect us:
`<Toaster />` mounts once in `apps/web/src/routes/__root.tsx` and never unmounts.

**To remove** once a Base UI release includes #5950:

1. Check the release notes for the fix, then delete this file's section and the patch file.
2. Remove the `@base-ui/react@1.9.0` entry from `patchedDependencies` in the root `package.json`.
3. Upgrade `@base-ui/react` in `apps/web/package.json` (it is pinned to the patched version) and run `bun install`.
4. Remove the comment above `createToastManager()` in `apps/web/src/components/toast.tsx`.
5. Fire a toast from a route loader, open that route in a fresh tab, and confirm the toast still shows.
