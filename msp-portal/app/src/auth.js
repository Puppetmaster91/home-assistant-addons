// Middleware til login og roller
function requireLogin(req, res, next) {
  if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  next();
}
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
    if (!roles.includes(req.user.role)) return res.status(403).render('error', { title: 'Ingen adgang', message: 'Din rolle har ikke adgang til denne side.' });
    next();
  };
}
const STAFF = ['director', 'sales', 'support'];
function flash(req, type, msg) { req.session.flash = { type, msg }; }
module.exports = { requireLogin, requireRole, STAFF, flash };
