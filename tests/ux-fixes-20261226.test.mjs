import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
const read=f=>fs.readFileSync(f,'utf8');
test('restarting unified',()=>{assert.match(read('agent/internal/dockerctl/collect_docker.go'),/restarting/);assert.match(read('src/features/docker/DockerView.tsx'),/filter === "stopped" && c.status !== "stopped"/);assert.match(read('src/features/docker/DockerContainerList.tsx'),/c.status === "restarting" \|\| \(locked/);});
test('units and volume',()=>{assert.match(read('src/lib/format.ts'),/fmtCompactRate[\s\S]*return fmtMbps/);assert.match(read('src/components/v5/OverviewV5.tsx'),/fmtBytes\(bytes\)/);assert.match(read('src/components/v5/OverviewV5.tsx'),/未采集/);});
test('route loading preload',()=>{assert.match(read('src/App.tsx'),/MODULE_PRELOADERS/);assert.match(read('src/App.tsx'),/正在加载/);});
