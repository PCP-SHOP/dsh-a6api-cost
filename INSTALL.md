# Installing dsh-a6api-cost on a fresh DSH setup

A local DSH bundle that reports actual a6api spend: this chat's cost beside the
model picker, and "today / all time" in the left panel. No npm publication —
it installs straight from this folder.

## 1. Put the plugin somewhere permanent

Unzip `dsh-a6api-cost-1.2.1.zip` (current release; earlier archives install
the same way) into any folder you will keep, for example:

```
E:\AI\Plugins\dsh-a6api-cost
```

The install links to this folder rather than copying it — deleting the folder
later breaks the plugin, so let it live there.

## 2. Install

### Option A — command line

```cmd
dsh plugin --profile desktop add E:\AI\Plugins\dsh-a6api-cost
```

`desktop` is the profile name on this machine; drop it or substitute your own
profile where needed. The command registers the bundle in the profile and
enables it.

### Option B — through the GUI

In the **Plugins** section of the DSH interface use the install action and
point it at the extracted folder. It takes a folder, not the zip.

Then restart DSH.

## 3. Enter credentials (otherwise the figures stay dashed)

Open **Plugins → Installed → dsh-a6api-cost** (the bundle's page in the plugin
manager). Two fields:

- **Access token** — the personal-area (console) access token from a6api.
  Not the model API key: the dashboard rejects API keys.
- **User ID** — the numeric account id. a6api does not show it openly; the
  reliable way is `https://api.a6api.vip/api/user/self` with the
  `Authorization: Bearer <access token>` header — the response's `data.id`
  is the number. A helper script can do this:

  ```cmd
  curl -H "Authorization: Bearer YOUR_TOKEN" https://api.a6api.vip/api/user/self
  ```

Enter both, press **Apply**. The plugin immediately validates the pair with a
real reconciliation: a working pair answers "Saved", a rejected one shows the
server's reason. No restart needed after saving.

Secrets are stored in the harness credential store (`~/.dsh/.credentials.yaml`
refs `A6API_ACCESS_TOKEN` / `A6API_USER_ID`), masked on screen, and are not
part of this package — the shipped zip ships with both fields empty.

## What it does once running

- Captures every model call, joins each one to the a6api billing log by token
  identity, and prices it from the actual charge (quota / 500 000 = USD),
  not from a price table.
- Reconciles automatically on an interval; the FX rate (USD → display
  currency) refreshes daily and is cached.
- Shows: this chat's cost beside the model picker; "today / all time" in the
  left panel; a full settings page with per-channel and per-day breakdowns and
  a reset button (with confirmation).

## Notes

- Statistics start from zero at install time; past chats are not backfilled.
- To update later: replace the folder contents with the new version and run
  the same `add` command again, or reinstall through the GUI, then restart.
- Removing: the Plugins section's disable/remove action, or
  `dsh plugin --profile desktop remove dsh-a6api-cost`.
