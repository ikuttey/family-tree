/* Pure relationship graph engine. It is intentionally independent of the DOM so it can be tested. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.FamilyTreeRelationshipEngine = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const BIOLOGICAL = new Set(['parent']);
  const ADOPTIVE = new Set(['adoptive_parent']);
  const GUARDIAN = new Set(['stepparent', 'foster_parent', 'guardian', 'unknown_parent']);
  const PARENT_TYPES = new Set([...BIOLOGICAL, ...ADOPTIVE, ...GUARDIAN]);
  const SPOUSE_TYPES = new Set(['spouse', 'former_spouse']);

  function active(link) { return link && !link.deleted_at; }
  function parentLike(link, include = PARENT_TYPES) { return active(link) && include.has(link.relationship_type); }

  function buildGraph(people, links) {
    const ids = new Set((people || []).filter(person => !person.deleted_at).map(person => person.id));
    const up = new Map(), down = new Map(), side = new Map(), byId = new Map();
    const ensure = (map, id) => { if (!map.has(id)) map.set(id, []); return map.get(id); };
    (links || []).filter(active).forEach(link => {
      if (!ids.has(link.parent_id) || !ids.has(link.child_id)) return;
      byId.set(link.id, link);
      const relation = link.relationship_type;
      if (PARENT_TYPES.has(relation)) {
        ensure(up, link.child_id).push({ id: link.parent_id, link, direction: 'up' });
        ensure(down, link.parent_id).push({ id: link.child_id, link, direction: 'down' });
      } else if (SPOUSE_TYPES.has(relation)) {
        ensure(side, link.parent_id).push({ id: link.child_id, link, direction: 'side' });
        ensure(side, link.child_id).push({ id: link.parent_id, link, direction: 'side' });
      }
    });
    return { ids, up, down, side, byId };
  }

  function neighbours(graph, id, options = {}) {
    const includeMarriage = options.includeMarriage !== false;
    const result = [];
    if (options.direction !== 'down') result.push(...(graph.up.get(id) || []));
    if (options.direction !== 'up') result.push(...(graph.down.get(id) || []));
    if (includeMarriage) result.push(...(graph.side.get(id) || []));
    return result;
  }

  function ancestors(graph, id, options = {}) {
    const types = options.types || PARENT_TYPES;
    const result = new Map([[id, 0]]), queue = [id];
    while (queue.length) {
      const current = queue.shift();
      (graph.up.get(current) || []).forEach(edge => {
        if (!parentLike(edge.link, types)) return;
        const distance = result.get(current) + 1;
        if (!result.has(edge.id) || distance < result.get(edge.id)) {
          result.set(edge.id, distance);
          queue.push(edge.id);
        }
      });
    }
    return result;
  }

  function descendants(graph, id, options = {}) {
    const types = options.types || PARENT_TYPES;
    const result = new Map([[id, 0]]), queue = [id];
    while (queue.length) {
      const current = queue.shift();
      (graph.down.get(current) || []).forEach(edge => {
        if (!parentLike(edge.link, types)) return;
        const distance = result.get(current) + 1;
        if (!result.has(edge.id) || distance < result.get(edge.id)) {
          result.set(edge.id, distance);
          queue.push(edge.id);
        }
      });
    }
    return result;
  }

  function shortestPath(graph, from, to, options = {}) {
    if (!graph.ids.has(from) || !graph.ids.has(to)) return null;
    const queue = [from], previous = new Map([[from, null]]), via = new Map();
    while (queue.length) {
      const current = queue.shift();
      if (current === to) break;
      neighbours(graph, current, options).forEach(edge => {
        if (!previous.has(edge.id)) {
          previous.set(edge.id, current);
          via.set(edge.id, edge.link);
          queue.push(edge.id);
        }
      });
    }
    if (!previous.has(to)) return null;
    const ids = [], links = [];
    let current = to;
    while (current !== null) {
      ids.unshift(current);
      if (via.has(current)) links.unshift(via.get(current));
      current = previous.get(current);
    }
    return { ids, links };
  }

  function directRelation(graph, from, to) {
    const edges = neighbours(graph, from);
    const edge = edges.find(item => item.id === to);
    if (!edge) return null;
    if (SPOUSE_TYPES.has(edge.link.relationship_type)) return { label: edge.link.relationship_type === 'former_spouse' ? 'Former spouse' : 'Spouse', kind: 'marriage', path: { ids: [from, to], links: [edge.link] } };
    if (BIOLOGICAL.has(edge.link.relationship_type)) return { label: edge.direction === 'up' ? 'Biological parent' : 'Biological child', kind: 'biological', path: { ids: [from, to], links: [edge.link] } };
    if (ADOPTIVE.has(edge.link.relationship_type)) return { label: edge.direction === 'up' ? 'Adoptive parent' : 'Adopted child', kind: 'adoptive', path: { ids: [from, to], links: [edge.link] } };
    return { label: edge.direction === 'up' ? 'Parent or guardian' : 'Child or ward', kind: 'guardian', path: { ids: [from, to], links: [edge.link] } };
  }

  function commonAncestor(graph, from, to, types) {
    const first = ancestors(graph, from, { types }), second = ancestors(graph, to, { types });
    let best = null, score = Infinity;
    first.forEach((distance, id) => {
      if (!second.has(id)) return;
      const candidate = distance + second.get(id);
      if (candidate < score) { score = candidate; best = id; }
    });
    return best ? { id: best, from: first.get(best), to: second.get(best), first, second } : null;
  }

  function peopleLabel(people, id) {
    const person = (people || []).find(item => item.id === id);
    return person?.gender === 'female' ? 'aunt' : person?.gender === 'male' ? 'uncle' : 'aunt/uncle';
  }

  function relationship(graph, people, from, to) {
    if (from === to) return { label: 'Same person', kind: 'self', path: { ids: [from], links: [] } };
    const direct = directRelation(graph, from, to);
    if (direct) return direct;
    const biological = commonAncestor(graph, from, to, BIOLOGICAL);
    if (biological) {
      const { from: firstDistance, to: secondDistance, id: ancestorId } = biological;
      const path = shortestPath(graph, from, to, { includeMarriage: false });
      if (firstDistance === 0) return { label: `Your ${'great-'.repeat(Math.max(0, secondDistance - 2))}grandchild`, kind: 'biological', commonAncestor: ancestorId, path };
      if (secondDistance === 0) return { label: `Your ${'great-'.repeat(Math.max(0, firstDistance - 2))}grandparent`, kind: 'biological', commonAncestor: ancestorId, path };
      if (firstDistance === 1 && secondDistance === 1) {
        const firstParents = new Set((graph.up.get(from) || []).filter(edge => edge.link.relationship_type === 'parent').map(edge => edge.id));
        const secondParents = new Set((graph.up.get(to) || []).filter(edge => edge.link.relationship_type === 'parent').map(edge => edge.id));
        const shared = [...firstParents].filter(id => secondParents.has(id)).length;
        return { label: shared >= 2 ? 'Full siblings' : 'Half-siblings', kind: 'biological', commonAncestor: ancestorId, path };
      }
      if (firstDistance === 1 && secondDistance > 1) return { label: `Your ${'great-'.repeat(Math.max(0, secondDistance - 2))}niece/nephew`, kind: 'biological', commonAncestor: ancestorId, path };
      if (secondDistance === 1 && firstDistance > 1) return { label: `Your ${'great-'.repeat(Math.max(0, firstDistance - 2))}aunt/uncle`, kind: 'biological', commonAncestor: ancestorId, path };
      const degree = Math.min(firstDistance, secondDistance) - 1;
      const ordinal = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth'][degree] || `${degree}th`;
      const removed = Math.abs(firstDistance - secondDistance);
      return { label: `${ordinal} cousins${removed ? ` ${removed === 1 ? 'once' : `${removed} times`} removed` : ''}`, kind: 'biological', commonAncestor: ancestorId, path };
    }
    const nonBiological = commonAncestor(graph, from, to, PARENT_TYPES);
    if (nonBiological) {
      const path = shortestPath(graph, from, to, { includeMarriage: false });
      return { label: 'Connected through adoptive or guardian relationships', kind: 'non-biological', commonAncestor: nonBiological.id, path };
    }
    const path = shortestPath(graph, from, to);
    if (path?.links.some(link => SPOUSE_TYPES.has(link.relationship_type))) return { label: 'Connected through marriage or an in-law path', kind: 'marriage', path };
    return { label: 'No recorded relationship', kind: 'unknown', path: null };
  }

  return { BIOLOGICAL, ADOPTIVE, GUARDIAN, PARENT_TYPES, SPOUSE_TYPES, buildGraph, neighbours, ancestors, descendants, shortestPath, relationship };
}));
