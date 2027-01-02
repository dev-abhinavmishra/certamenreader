/**
 * The mark beside the name of the site's developer. The server decides who has
 * it, from `dev` on the account, so a username alone never earns it.
 * @param {boolean} [dev]
 */
export const devBadge = dev => (dev ? ' <span class="dev-badge" title="Makes CertamenReader">dev</span>' : '');
