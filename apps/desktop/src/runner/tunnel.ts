import { resolve } from "node:path"

/**
 * The tunnel's dev and test overrides, from the environment the app was started with (the runner's
 * utility process inherits it): `NOVADECK_TUNNEL_URL`, a relay to use where the person names none
 * (a local one, so a dev build or a screenshot never touches Novadeck's), and
 * `NOVADECK_LINK_CLIENT`, another built copy of the channel library, as the server reads them.
 * A released app sets neither: its runner carries the library, bundled from the package.
 */
export const tunnelOverrides = (
  env: Readonly<Record<string, string | undefined>>,
): { readonly relay?: string; readonly link?: string } => ({
  ...(env.NOVADECK_TUNNEL_URL ? { relay: env.NOVADECK_TUNNEL_URL } : {}),
  ...(env.NOVADECK_LINK_CLIENT ? { link: resolve(env.NOVADECK_LINK_CLIENT) } : {}),
})
