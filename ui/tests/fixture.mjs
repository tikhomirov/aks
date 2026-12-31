import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { paths } from '../../src/aks/paths.mjs';
import { openMemory, openHistory } from '../../src/aks/db.mjs';
import { registerProject } from '../../src/aks/modules/projects/index.mjs';
import { startUi } from '../../src/aks/ui.mjs';

export async function fixture({ seed = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-dashboard-'));
  const p = paths({ home: path.join(root, 'storage') });
  const ui = await startUi({ p, port: 0, cwd: root, quiet:true });
  const db = openMemory({ p });
  const history = openHistory({ p });
  try {
    const names = { AKS:'AKS', WEB:'Web Studio', API:'Backend API', DOC:'Docs', MBL:'Mobile', CLD:'Cloud', DSH:'Dashboard', OPS:'DevOps' };
    for (const [code,name] of Object.entries(names)) {
      const dir = path.join(root, code);
      fs.mkdirSync(dir);
      registerProject(db,{id:'p_'+code,code,name,path:dir});
    }
    if (seed) {
      const projectIds = Object.keys(names);
      const statuses = ['done','in_progress','planned','done','blocked','done','in_progress','done','planned','done'];
      const agents = ['Codex','Claude Code','OpenCode','BB'];
      const titles = ['Синхронизация проектов с BB','Настройка локального поиска','Проверка API интеграций','Обновление документации','Импорт истории сессий'];
      const descriptions = ['Обновить правила проверки задач','Добавить фильтры по проектам','Проверить синхронизацию с Jira','Настроить импорт истории','Собрать отчёт о покрытии'];
      const memos = ['Соглашения по именованию веток','Правила работы с памятью','Настройки агентов по умолчанию','Проверка качества кода','Структура каталога навыков'];
      const amounts = {
        sessions:[10,16,13,22,18,26,17,14,24,20,28,21,24,32],
        tasks:[3,7,5,12,8,7,9,4,9,12,14,9,17,13],
        memories:[1,3,7,4,4,11,4,2,6,3,7,4,6,9],
      };
      const insertTask = db.prepare('INSERT INTO tasks(id,project_id,number,description,kind,assignee,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)');
      const insertMemory = db.prepare("INSERT INTO memories(project_id,title,body,key,scope,type,status,hash,created_at,updated_at) VALUES(?,?,?,?,'project','rule',?,?,?,?)");
      const insertSession = history.prepare('INSERT INTO sessions(id,project_id,agent,title,started_at,created_at) VALUES(?,?,?,?,?,?)');
      history.exec("BEGIN");
      db.exec("BEGIN");
      let sequence = 0;
      for (let d=0; d<14;d++) {
        const day = Date.now() - (13-d)*86400000;
        for (const [kind,series] of Object.entries(amounts)) {
          for (let i=0;i<series[d];i++) {
            sequence++;
            const code = projectIds[sequence % 8];
            const project = 'p_'+code;
            const now = day - (i*3 + ['tasks','memories','sessions'].indexOf(kind)+1)*600000;
            const agent = agents[sequence%4];
            if (kind==='sessions') {
              insertSession.run('s'+sequence,project,agent,titles[sequence%5],now,now);
            } else if (kind==='tasks') {
              insertTask.run(code+'-'+sequence,project,sequence,descriptions[sequence%5],'docs',agent,statuses[sequence%10],now,now);
            } else {
              insertMemory.run(project,memos[sequence%5],'Тестовая запись о соглашениях команды.','key'+sequence,sequence%17?'active':'proposed','hash'+sequence,now,now);
            }
          }
        }
      }
      db.exec("COMMIT");
      history.exec("COMMIT");
    }
  } finally { db.close(); history.close(); }
  return { ...ui, p, async cleanup() { await ui.close(); fs.rmSync(root,{recursive:true,force:true}); } };
}
