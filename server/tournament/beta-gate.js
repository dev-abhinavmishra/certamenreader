// While tournaments are in beta only admins may use them. This stands in front
// of the pages, their scripts and the API, so for anyone else, tournament
// organizers included, the section does not exist. The live connection asks
// mayUse() too (see index.js here).

import { TOURNAMENTS_PUBLIC } from '../../constants.js';

// Google Forms sign-ups arrive with no session. The import key in the body is
// their credential, checked by the route itself.
const FORM_RESPONSE = /^\/[0-9a-f]{24}\/import\/form-response$/;

/**
 * @param {object} options
 * @param {(username: string | null) => Promise<{ admin: boolean }>} options.getAccess
 * @param {(session: object) => string | null} options.getUsername
 * @param {boolean} [options.isPublic]
 */
export function createBetaGate ({ getAccess, getUsername, isPublic = TOURNAMENTS_PUBLIC }) {
  const mayUse = async username => isPublic || (!!username && (await getAccess(username)).admin === true);

  return {
    mayUse,

    /** Pages: anyone else is sent home. */
    async pages (req, res, next) {
      if (await mayUse(getUsername(req.session))) return next();
      // Never let a browser keep this answer: the person may become an admin.
      res.setHeader('Cache-Control', 'no-store');
      if (/\.\w+$/.test(req.path)) return res.sendStatus(404);
      res.redirect('/');
    },

    /** API: anyone else gets the answer an unknown address gets. */
    async api (req, res, next) {
      if (req.method === 'POST' && FORM_RESPONSE.test(req.path)) return next();
      if (await mayUse(getUsername(req.session))) return next();
      res.status(404).json({ error: 'Not found.' });
    }
  };
}
