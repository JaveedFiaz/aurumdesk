# Use the agent on your phone

Free, and private: only devices signed in to your own Tailscale account can reach the agent. It is not on the public internet.
The agent keeps running on your PC, so the PC must be on, awake and connected.

## Turn it on

1. On the PC, install [Tailscale](https://tailscale.com/download) and sign in. The free Personal plan is enough. It is for personal, non-commercial use.
2. Double-click `phone-on.bat`. The first time, Tailscale shows a link: open it, allow HTTPS, and return to the window.
3. The window shows your address, such as `https://my-pc.example.ts.net`. It is also in **Settings > Phone**.
4. On the phone, install the Tailscale app, sign in with the **same account** and switch it on.
5. Open the address in the phone's browser and sign in with your agent name and password.

To get an icon: on iPhone, **Share > Add to Home Screen**. On Android, **menu > Add to Home screen**.

## Good to know

- Set Windows not to sleep while the agent should work: **Settings > System > Power**.
- Allowing HTTPS puts the PC's Tailscale name in a public list of certificates. The name alone gives no access. Rename the PC in Tailscale first if its name is personal.
- Do not use Tailscale **Funnel** for the agent. It makes things public, and the agent refuses it.
- Lost your phone? Remove it at https://login.tailscale.com/admin/machines, or run `phone-off.bat` until you can.
- `phone-off.bat` turns phone access off.

## If it does not open

| What you see | What to do |
|---|---|
| The page does not load | Check that Tailscale is on, on both devices with the same account, and that the PC is awake. |
| "Unknown host" | The PC's Tailscale name changed. Run `phone-on.bat` again. |
| "Only your own devices can open the agent" | That device is not signed in as a person. Sign in on it with your own account. |
