const test=require('node:test');const assert=require('node:assert/strict');const e=require('../relationship-engine.js');
const people=['a','b','c','d','e','f','g','h','z'].map(id=>({id}));
const links=[['a','c'],['b','c'],['a','d'],['b','d'],['c','e'],['d','f'],['a','g']].map(([parent_id,child_id],i)=>({id:String(i),parent_id,child_id,relationship_type:'parent'}));
links.push({id:'s',parent_id:'e',child_id:'h',relationship_type:'spouse'});
const graph=e.buildGraph(people,links);const rel=(a,b)=>e.relationship(graph,people,a,b).label;
test('direct and extended biological relationships',()=>{assert.equal(rel('c','a'),'Biological parent');assert.equal(rel('a','e'),'Your grandchild');assert.equal(rel('c','d'),'Full siblings');assert.equal(rel('c','g'),'Half-siblings');assert.equal(rel('e','f'),'first cousins');});
test('spouse and disconnected profiles',()=>{assert.equal(rel('e','h'),'Spouse');assert.equal(rel('a','z'),'No recorded relationship');assert.equal(rel('a','a'),'Same person');});
test('deleted links are ignored',()=>{const g=e.buildGraph(people,[{...links[0],deleted_at:'2026-01-01'}]);assert.equal(e.relationship(g,people,'a','c').label,'No recorded relationship');});
