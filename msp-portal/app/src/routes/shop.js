// Webshop: offentlig butik + administration af varer og ordrer
const router = require('express').Router();
const { db, audit, getSettings, setSetting } = require('../db');
const shop = require('../shop');
const PKG = require('../packages');
require('../address'); // customers.person
const { requireRole, requirePerm, is, flash } = require('../auth');

const SALES = ['director', 'sales'];
const items = (all) => db.prepare(`SELECT * FROM shop_items ${all ? '' : 'WHERE active=1'} ORDER BY category, name`).all();
// Kunder, der er logget ind, ser altid priser. Ellers styres det af indstillingen.
const showPrices = (req) => req.user?.role === 'customer' || (req.user && req.user.role !== 'customer') || getSettings().shop_prices !== '0';
function cartView(req) {
  const cart = req.session.cart || [];
  return cart.map((l) => { const i = db.prepare('SELECT * FROM shop_items WHERE id=? AND active=1').get(l.id); return i && { ...i, qty: l.qty }; }).filter(Boolean);
}
const shopGuard = (req, res, next) => (shop.on() ? next() : res.status(404).render('error', { title: 'Ikke fundet', message: 'Webshoppen er ikke åben.' }));

// ---------- Offentlig ----------
router.get('/shop', shopGuard, (req, res) => {
  const all = items(false), cats = [...new Set(all.map((i) => i.category).filter(Boolean))];
  const cat = cats.includes(req.query.cat) ? req.query.cat : '';
  const me = req.user?.role === 'customer' ? { ...req.user, c: db.prepare('SELECT * FROM customers WHERE id=?').get(req.user.customer_id) } : null;
  res.render('shop', { title: 'Webshop', list: cat ? all.filter((i) => i.category === cat) : all, cats, cat, cart: cartView(req), prices: showPrices(req), me, done: req.query.done, sent: req.query.sent });
});
router.post('/shop/cart', shopGuard, (req, res) => {
  const id = Number(req.body.id), qty = Math.max(0, Math.min(99, Number(req.body.qty ?? 1)));
  const cart = req.session.cart || [];
  const l = cart.find((x) => x.id === id);
  if (req.body.set != null) { if (l) l.qty = qty; } else if (l) l.qty = Math.min(99, l.qty + 1); else if (db.prepare('SELECT 1 FROM shop_items WHERE id=? AND active=1').get(id)) cart.push({ id, qty: 1 });
  req.session.cart = cart.filter((x) => x.qty > 0);
  res.redirect('/shop' + (req.body.cat ? '?cat=' + encodeURIComponent(req.body.cat) : '') + '#kurv');
});
router.post('/shop/order', shopGuard, (req, res) => {
  const b = req.body, cart = cartView(req), prices = showPrices(req);
  if (b.website) return res.redirect('/shop?done=1'); // bot
  if (!cart.length) return res.redirect('/shop');
  if (!b.name || !b.email) { flash(req, 'error', 'Udfyld navn og e-mail.'); return res.redirect('/shop#kurv'); }
  const cust = req.user?.role === 'customer' ? req.user.customer_id : null;
  const isQuote = !prices ? 1 : 0;
  const pay = isQuote ? 'forespoergsel' : (b.pay === 'faktura' && cust ? 'faktura' : 'overforsel');
  const id = db.transaction(() => {
    const oid = db.prepare('INSERT INTO orders(customer_id,user_id,name,email,phone,company,address,note,pay,is_quote,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,datetime(\'now\'))')
      .run(cust, req.user?.id || null, b.name.slice(0, 200), b.email.slice(0, 200), (b.phone || '').slice(0, 50), (b.company || '').slice(0, 200), (b.address || '').slice(0, 300), (b.note || '').slice(0, 2000), pay, isQuote).lastInsertRowid;
    for (const i of cart) {
      db.prepare('INSERT INTO order_lines(order_id,item_id,description,vendor,model,qty,unit_price,warranty_months) VALUES (?,?,?,?,?,?,?,?)').run(oid, i.id, i.name, i.vendor, i.model, i.qty, i.price, i.warranty_months);
      if (!isQuote && i.stock != null) db.prepare('UPDATE shop_items SET stock=MAX(0, stock-?) WHERE id=?').run(i.qty, i.id);
    }
    return oid;
  })();
  if (cust) audit(req.user.id, 'shop.order', cust, `Ordre #${id}`, req.ip);
  req.session.cart = [];
  res.redirect(`/shop?done=${id}&sent=${isQuote ? 'q' : 'o'}`);
});

// ---------- Administration ----------
router.get('/webshop', requireRole(...SALES), (req, res) => {
  const tab = req.query.tab === 'varer' ? 'varer' : 'ordrer';
  const orders = db.prepare('SELECT o.*, c.name cname FROM orders o LEFT JOIN customers c ON c.id=o.customer_id ORDER BY o.created_at DESC LIMIT 300').all().map((o) => ({ ...o, total: shop.total(shop.lines(o.id)) }));
  res.render('webshop', { title: 'Webshop', tab, orders, items: items(true), S: shop });
});
router.post('/webshop/toggle', requirePerm('settings'), (req, res) => {
  const on = shop.on(); setSetting('shop_enabled', on ? '0' : '1');
  audit(req.user.id, on ? 'shop.closed' : 'shop.opened', null, null, req.ip);
  flash(req, 'ok', on ? 'Webshoppen er lukket.' : 'Webshoppen er åben.');
  res.redirect(req.get('referer')?.includes('/settings') ? '/settings#webshop' : '/webshop');
});
const itemFields = (b) => [b.name, b.vendor || null, b.model || null, b.category || null, b.description || null, Number(b.price || 0), b.stock === '' || b.stock == null ? null : Math.max(0, Number(b.stock)), Number(b.warranty_months || 0), b.active ? 1 : 0];
router.post('/webshop/items', requireRole(...SALES), (req, res) => {
  if (!req.body.name) return res.redirect('/webshop?tab=varer');
  db.prepare('INSERT INTO shop_items(name,vendor,model,category,description,price,stock,warranty_months,active) VALUES (?,?,?,?,?,?,?,?,?)').run(...itemFields({ ...req.body, active: 1 }));
  flash(req, 'ok', 'Varen er oprettet.'); res.redirect('/webshop?tab=varer');
});
router.post('/webshop/items/:id', requireRole(...SALES), (req, res) => {
  db.prepare('UPDATE shop_items SET name=?,vendor=?,model=?,category=?,description=?,price=?,stock=?,warranty_months=?,active=? WHERE id=?').run(...itemFields(req.body), req.params.id);
  flash(req, 'ok', 'Varen er gemt.'); res.redirect('/webshop?tab=varer#item-' + req.params.id);
});
router.post('/webshop/items/:id/delete', requireRole(...SALES), (req, res) => {
  db.prepare('DELETE FROM shop_items WHERE id=?').run(req.params.id);
  flash(req, 'ok', 'Varen er slettet.'); res.redirect('/webshop?tab=varer');
});

const getOrder = (id) => db.prepare('SELECT o.*, c.name cname FROM orders o LEFT JOIN customers c ON c.id=o.customer_id WHERE o.id=?').get(id);
router.get('/webshop/orders/:id', requireRole(...SALES), (req, res) => {
  const o = getOrder(req.params.id);
  if (!o) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Ordren findes ikke.' });
  const ls = shop.lines(o.id);
  res.render('order', { title: `Ordre #${o.id}`, o, ls, total: shop.total(ls), S: shop, customers: db.prepare('SELECT id,name FROM customers ORDER BY name').all() });
});
router.post('/webshop/orders/:id/status', requireRole(...SALES), (req, res) => {
  const o = getOrder(req.params.id), to = req.body.status;
  if (!o || !shop.OSTATUS[to] || to === o.status) return res.redirect('/webshop/orders/' + req.params.id);
  const ls = shop.lines(o.id), cid = Number(req.body.customer_id) || o.customer_id;
  db.transaction(() => {
    if (req.body.customer_id !== undefined) db.prepare('UPDATE orders SET customer_id=? WHERE id=?').run(cid || null, o.id);
    // Annullering lægger varerne tilbage på lager
    if (to === 'cancelled' && !o.is_quote) for (const l of ls) db.prepare('UPDATE shop_items SET stock=stock+? WHERE id=? AND stock IS NOT NULL').run(l.qty, l.item_id);
    if (o.status === 'cancelled' && !o.is_quote) for (const l of ls) db.prepare('UPDATE shop_items SET stock=MAX(0,stock-?) WHERE id=? AND stock IS NOT NULL').run(l.qty, l.item_id);
    // Levering til en kunde: udstyret kommer på garantilisten, og ved faktura på næste faktura
    if (to === 'delivered' && cid) {
      const today = new Date().toISOString().slice(0, 10);
      for (const l of ls) {
        if (l.warranty_months > 0) db.prepare('INSERT INTO products(customer_id,name,vendor,model,purchase_date,warranty_months,price,notes) VALUES (?,?,?,?,?,?,?,?)')
          .run(cid, l.qty > 1 ? `${l.description} x${l.qty}` : l.description, l.vendor, l.model, today, l.warranty_months, l.unit_price * l.qty, `Webshop-ordre #${o.id}`);
        if (o.pay === 'faktura') db.prepare('INSERT INTO materials(customer_id,date,description,qty,unit_price) VALUES (?,?,?,?,?)').run(cid, today, `${l.description} (ordre #${o.id})`, l.qty, l.unit_price);
      }
    }
    db.prepare("UPDATE orders SET status=?, updated_at=datetime('now') WHERE id=?").run(to, o.id);
  })();
  audit(req.user.id, 'shop.order_status', cid || null, `#${o.id} → ${to}`, req.ip);
  flash(req, 'ok', to === 'delivered' && cid ? 'Ordren er leveret. Udstyret er lagt på kundens garantiliste' + (o.pay === 'faktura' ? ' og kommer med på næste faktura.' : '.') : 'Status er opdateret.');
  res.redirect('/webshop/orders/' + o.id);
});
router.post('/webshop/orders/:id/quote', requireRole(...SALES), (req, res) => {
  const o = getOrder(req.params.id); if (!o) return res.redirect('/webshop');
  const q = db.prepare("INSERT INTO quotes(customer_id,prospect_name,title,package,status,created_by) VALUES (?,?,?,?,'draft',?)")
    .run(o.customer_id, o.customer_id ? null : (o.company || o.name), `Udstyr til ${o.company || o.name}`, PKG.defaultKey('usage'), req.user.id).lastInsertRowid;
  for (const l of shop.lines(o.id)) db.prepare('INSERT INTO quote_lines(quote_id,description,qty,unit_price,recurring) VALUES (?,?,?,?,0)').run(q, l.description, l.qty, l.unit_price);
  db.prepare("UPDATE orders SET quote_id=?, status=CASE WHEN status='new' THEN 'confirmed' ELSE status END, updated_at=datetime('now') WHERE id=?").run(q, o.id);
  flash(req, 'ok', `Tilbud #${q} er oprettet ud fra ordren.`); res.redirect('/quotes/' + q);
});
router.post('/webshop/orders/:id/customer', requireRole(...SALES), (req, res) => {
  const o = getOrder(req.params.id); if (!o || o.customer_id) return res.redirect('/webshop/orders/' + req.params.id);
  const cid = db.prepare("INSERT INTO customers(person,name,contact_name,email,phone,address,package) VALUES (?,?,?,?,?,?,?)").run(o.company ? 0 : 1, o.company || o.name, o.name, o.email, o.phone, o.address, PKG.defaultKey('usage')).lastInsertRowid;
  require('../numina').touch(cid);
  require('../custcode').fill();
  db.prepare('UPDATE orders SET customer_id=? WHERE id=?').run(cid, o.id);
  audit(req.user.id, 'customer.created', cid, `fra webshop-ordre #${o.id}`, req.ip);
  flash(req, 'ok', 'Kunden er oprettet og koblet på ordren.'); res.redirect('/webshop/orders/' + o.id);
});

module.exports = router;
