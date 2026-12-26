import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
const read=f=>fs.readFileSync(f,'utf8');
test('sort fallback',()=>{const s=read('src/features/clients/ClientListView.tsx');assert.match(s,/effectiveSort = sortBy === "traffic" && !hasTrafficData \? "rate"/);assert.match(s,/暂无累计流量数据，已按实时速率排序/);assert.match(s,/trafficOf\(b\) - trafficOf\(a\) \|\| rateOf/);});
test('classification separate',()=>{assert.match(read('src/engine/normalize/clientsAndPorts.ts'),/classification: inferred\.model/);assert.match(read('src/features/clients/ClientDetailView.tsx'),/推测分类/);assert.match(read('src/features/clients/ClientListView.tsx'),/推测分类/);});
test('search names align sidebar',()=>{const s=read('src/components/GlobalSearch.tsx');assert.match(s,/page\("clients", tr\("网络终端"\)[^)]*在线终端/);assert.match(s,/page\("settings-plugins", tr\("网关设置"\)[^)]*系统设置/);assert.doesNotMatch(s,/label: tr\("在线终端"\)|label: tr\("系统设置"\)/);});
test('ap scope',()=>{assert.match(read('src/features/overview/OverviewWanSection.tsx'),/直连 AP/);assert.match(read('src/features/clients/ClientListView.tsx'),/router-ap[\s\S]{0,120}parts\.push\(c\.ip\)/);});
