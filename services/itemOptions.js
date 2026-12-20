const { fail, isObjectId } = require("../utils/http");

const round2 = (n) => Math.round(n * 100) / 100;

// What a customer picked for one bag line, as the client sends it:
// { size: sizeId, choices: [choiceId, ...] }. Returns ids as strings, sorted, so
// the same dish with the same picks is always the same line.
function readPicks(raw) {
  const size = raw?.size ? String(raw.size) : "";
  if (size && !isObjectId(size)) fail(400, "An item in your bag has an invalid size");
  const list = raw?.choices === undefined ? [] : raw.choices;
  if (!Array.isArray(list) || list.length > 40) fail(400, "An item in your bag has invalid options");
  const choices = [...new Set(list.map(String))].sort();
  if (choices.some((c) => !isObjectId(c))) fail(400, "An item in your bag has invalid options");
  return { size, choices };
}

const lineKey = (id, { size, choices }) => [id, size, choices.join(".")].join("|");

// Checks the picks against the dish and prices one unit. The dish's discount
// applies to its size price; option prices are added in full.
// -> { unitPrice, size?: { id, name }, choices: [{ id, group, name, price }], variant }
function priceUnit(p, { size, choices }) {
  const sizes = p.sizes || [];
  const groups = p.options || [];
  let base = p.price;
  let picked;
  if (sizes.length) {
    if (!size) fail(400, `Choose a size for ${p.name}`);
    picked = sizes.find((s) => String(s._id) === size);
    if (!picked) fail(409, `The size you chose for ${p.name} isn't available any more. Please choose again`);
    base = picked.price;
  } else if (size) fail(409, `${p.name} doesn't come in sizes any more. Please add it again`);

  const wanted = new Set(choices);
  const chosen = [];
  for (const g of groups) {
    const inGroup = g.choices.filter((c) => wanted.has(String(c._id)));
    inGroup.forEach((c) => wanted.delete(String(c._id)));
    if (g.required && !inGroup.length) fail(400, `Choose ${g.name.toLowerCase()} for ${p.name}`);
    const max = g.multi ? g.max || g.choices.length : 1;
    if (inGroup.length > max) fail(400, max === 1 ? `Choose one ${g.name.toLowerCase()} for ${p.name}` : `Choose up to ${max} ${g.name.toLowerCase()} for ${p.name}`);
    for (const c of inGroup) chosen.push({ id: c._id, group: g.name, name: c.name, price: c.price || 0 });
  }
  if (wanted.size) fail(409, `An option you chose for ${p.name} isn't available any more. Please add it again`);

  const unitPrice = round2(round2(base * (1 - (p.discount || 0) / 100)) + chosen.reduce((s, c) => s + c.price, 0));
  const variant = [picked?.name, ...chosen.map((c) => c.name)].filter(Boolean).join(" · ");
  return { unitPrice, size: picked ? { id: picked._id, name: picked.name } : undefined, choices: chosen, variant };
}

module.exports = { readPicks, lineKey, priceUnit };
