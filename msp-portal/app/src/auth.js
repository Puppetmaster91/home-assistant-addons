// Middleware til login, områder og rettigheder
// requireRole tjekker områder fra brugerens roller (director, support, sales, hr, staff, customer).
// requirePerm tjekker følsomme rettigheder (settings, billing, audit, roles, ...).
const deny = (res, msg) => res.status(403).render('error', { title: 'Ingen adgang', message: msg || 'Dine roller giver ikke adgang til denne side.' });
function requireLogin(req, res, next) {
  if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  next();
}
const is = (u, ...areas) => !!u && areas.some((a) => (u.areas ? u.areas.has(a) : u.role === a));
const may = (u, p) => !!u?.perms?.has(p);
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
    if (!is(req.user, ...roles)) return deny(res);
    next();
  };
}
function requirePerm(p) {
  return (req, res, next) => {
    if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
    if (!may(req.user, p)) return deny(res, 'Det kræver rettigheden "' + (require('./rbac').PERMS[p]?.[0] || p) + '".');
    next();
  };
}
const STAFF = ['director', 'sales', 'support'];
function flash(req, type, msg) { req.session.flash = { type, msg }; }
module.exports = { requireLogin, requireRole, requirePerm, is, may, STAFF, flash };
