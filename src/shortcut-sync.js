/** Three-way reconciliation of portable, one-folder-level shortcut trees. */
export function same(left, right) {
  if (Array.isArray(left)) return Array.isArray(right) && left.length === right.length && left.every((v, i) => same(v, right[i]));
  if (left && typeof left === 'object' && right && typeof right === 'object') {
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && same(left[key], right[key]));
  }
  return left === right;
}

export function conflict() {
  const error = new Error('两台设备分别修改了同一快捷方式或排序。请选择保留本机版本或使用云端版本。');
  error.code = 'SHORTCUT_CONFLICT';
  return error;
}

// Once a tree is synchronized, its IDs live on the actual editable items. A pre-sync
// editor or a legacy backup can still supply an item without an ID. Reuse its old ID
// only when its URL (or its folder name) unambiguously identifies it.
export function identify(items, reference = []) {
  const byKey = new Map(), used = new Set();
  function key(item) { return item.type === 'folder' ? 'f:' + item.name : 'u:' + item.url; }
  function index(values) {
    for (const item of values) {
      const k = key(item);
      byKey.set(k, byKey.has(k) ? null : item.syncId);
      if (Array.isArray(item.children)) index(item.children);
    }
  }
  function assign(values) {
    return values.map(item => {
      let id = item.syncId || byKey.get(key(item));
      if (!id || used.has(id)) id = crypto.randomUUID();
      used.add(id);
      return Array.isArray(item.children) ? { ...item, syncId: id, children: assign(item.children) } : { ...item, syncId: id };
    });
  }
  index(reference);
  return assign(items);
}

function flatten(items) {
  const nodes = new Map(), orders = new Map();
  function visit(children, parent) {
    orders.set(parent, children.map(item => item.syncId));
    for (const item of children) {
      if (!item.syncId || nodes.has(item.syncId)) throw conflict();
      const { children: nested, ...data } = item;
      nodes.set(item.syncId, { parent, data });
      if (nested) visit(nested, item.syncId);
    }
  }
  visit(items, null);
  return { nodes, orders };
}

function mergeOrder(base, local, remote, keep) {
  const l = local.filter(keep), r = remote.filter(keep);
  const ls = new Set(l), rs = new Set(r);
  const common = base.filter(id => ls.has(id) && rs.has(id));
  const cs = new Set(common);
  const original = l.filter(id => cs.has(id)), other = r.filter(id => cs.has(id));
  if (!same(original, common) && !same(other, common) && !same(original, other)) throw conflict();
  const [primary, supplement] = !same(original, common) ? [l, r] : [r, l];
  const order = [...primary], primaryIds = new Set(primary);
  // Anchor runs of newly added items before their next shared neighbor.
  let pending = [];
  for (const id of supplement) {
    if (!primaryIds.has(id)) pending.push(id);
    else if (pending.length) {
      order.splice(order.indexOf(id), 0, ...pending);
      pending = [];
    }
  }
  return [...order, ...pending];
}

export function mergeShortcutTrees(baseTree, localTree, remoteTree) {
  const base = flatten(baseTree), local = flatten(localTree), remote = flatten(remoteTree);
  const merged = new Map();
  for (const id of new Set([...base.nodes.keys(), ...local.nodes.keys(), ...remote.nodes.keys()])) {
    const b = base.nodes.get(id), l = local.nodes.get(id), r = remote.nodes.get(id);
    if (!same(l, b) && !same(r, b) && !same(l, r)) throw conflict();
    const selected = same(l, b) ? r : l;
    if (selected) merged.set(id, selected);
  }
  const emitted = new Set();
  function compose(parent) {
    const ids = mergeOrder(base.orders.get(parent) || [], local.orders.get(parent) || [], remote.orders.get(parent) || [],
      id => merged.has(id) && merged.get(id).parent === parent);
    return ids.map(id => {
      if (emitted.has(id)) throw conflict();
      emitted.add(id);
      const { data } = merged.get(id);
      if (data.type !== 'folder') return data;
      if (parent !== null) throw conflict();
      return { ...data, children: compose(id) };
    });
  }
  const result = compose(null);
  if (emitted.size !== merged.size) throw conflict();
  // The editable data model dissolves zero- and one-item folders.
  return result.flatMap(item => {
    if (item.type !== 'folder' || item.children.length > 1) return [item];
    return item.children.length && item.preserveGroup ? [item] : item.children;
  });
}
