// 剧情导演系统：像"生化危机"那样把游戏拆成章节，每章有独立场景故事、目标与敌人节奏。
// 通过 hooks 注入游戏能力，保持模块独立、易维护。

export const CHAPTERS = [
  {
    id: 1,
    title: '第一章 · 封锁',
    subtitle: 'CHAPTER 1 — QUARANTINE',
    story: [
      '加班到深夜，办公区突然封锁。',
      '广播里循环的不是下班通知，而是"请立即寻找补给"。',
      '咖啡机旁，同事的工位空了——只剩下一只机械键盘还在敲。',
    ],
    objective: '搜集 2 杯咖啡，活过 45 秒',
    duration: 45,
    goal: { coffees: 2 },
    waves: { interval: 14, cap: 4, types: ['juan','guo','hr'] },
    ambience: 0x1a2a3a,
    outro: '你灌下咖啡，听见走廊深处传来脚步声。事情还没完。',
  },
  {
    id: 2,
    title: '第二章 · 内卷蔓延',
    subtitle: 'CHAPTER 2 — THE GRIND',
    story: [
      '会议室的灯还亮着，投影仪上滚动着"自愿加班登记表"。',
      '卷王们占据工位，见到活人就抢咖啡续命。',
      '他们不再说话，只重复一句："这个需求很简单。"',
    ],
    objective: '反杀 2 名卷王，撑过 60 秒',
    duration: 60,
    goal: { kills: 2 },
    waves: { interval: 13, cap: 5, types: ['juan','juan','guo'] },
    ambience: 0x2a1a1a,
    outro: '甩锅侠从茶水间探出头，手里的文件上全是别人的名字。',
  },
  {
    id: 3,
    title: '第三章 · 甩锅风暴',
    subtitle: 'CHAPTER 3 — BLAME STORM',
    story: [
      '甩锅侠把整层楼的锅都甩了出来。',
      '拿到知识 Buff 的人会被他们盯上，召唤 HR 到场。',
      '茶水间的饮水机倒了，地上散落着没签字的绩效表。',
    ],
    objective: '使用 3 次知识反杀，生存 75 秒',
    duration: 75,
    goal: { skills: 3 },
    waves: { interval: 11, cap: 6, types: ['guo','guo','juan','hr'] },
    ambience: 0x2a2418,
    outro: 'HR 的扫描灯扫过走廊——真正的清算开始了。',
  },
  {
    id: 4,
    title: '终章 · 绩效清算',
    subtitle: 'FINAL CHAPTER — PERFORMANCE REVIEW',
    story: [
      'HR 带着最终名单来了。',
      '整层楼的灯一盏盏熄灭，只剩 HR 手中的扫描仪在闪。',
      '活到最后，或者被"优化"。',
    ],
    objective: '击败 HR 并存活 90 秒',
    duration: 90,
    goal: { hrKills: 1 },
    waves: { interval: 9, cap: 5, types: ['hr','juan','guo','hr'] },
    ambience: 0x2a1010,
    outro: '扫描仪熄灭了。你推开安全通道的门——外面是黎明。',
  },
];

export function createDirector(hooks) {
  const d = {
    chapterIndex: 0,
    timer: 0,
    waveTimer: 0,
    active: false,
    stats: { coffees:0, kills:0, skills:0, hrKills:0 },
    paused: false,

    start(index) {
      this.chapterIndex = index || 0;
      this.enter();
    },

    enter() {
      const ch = CHAPTERS[this.chapterIndex];
      if (!ch) { hooks.onComplete && hooks.onComplete(); return; }
      this.timer = 0;
      this.waveTimer = ch.waves.interval;
      this.stats = { coffees:0, kills:0, skills:0, hrKills:0 };
      this.mark0 = this.mark1 = this.mark2 = false;
      this.active = true;
      this.paused = false;
      hooks.setChapterInfo && hooks.setChapterInfo(ch);
      hooks.setWaveConfig(ch.waves);
      hooks.setAmbience(ch.ambience);
      hooks.resetStats && hooks.resetStats();
      hooks.clearEnemies();
      hooks.clearCoffees();
      hooks.spawnChapterEnemies(ch);
      hooks.spawnCoffees(3);
      hooks.showChapterCard(ch);
      hooks.say(ch.story[0]);
      this.active = true;
    },

    update(dt) {
      if (!this.active || this.paused || !hooks.isPlaying()) return;
      this.timer += dt;
      const ch = CHAPTERS[this.chapterIndex];
      if (!ch) return;
      this.waveTimer -= dt;
      if (this.waveTimer <= 0) {
        this.waveTimer = ch.waves.interval;
        hooks.spawnWave && hooks.spawnWave(ch);
      }
      const s = hooks.getStats();
      this.stats.coffees = s.coffees;
      this.stats.kills = s.kills;
      this.stats.skills = s.skills;
      this.stats.hrKills = s.hrKills;
      const progress = Math.min(this.timer/ch.duration, 1);
      hooks.setProgress(progress, ch.objective, this.stats, ch.goal);

      // 剧情旁白在关键时间点触发
      const marks = [0.25, 0.55, 0.8];
      marks.forEach((m, i) => {
        const key = 'mark'+i;
        if (!this[key] && progress >= m) {
          this[key] = true;
          if (ch.story[i+1]) hooks.say(ch.story[i+1]);
        }
      });
      if (this.timer >= ch.duration && this.goalMet(ch.goal)) this.next();
    },

    goalMet(goal) {
      if (!goal) return true;
      if (goal.coffees && this.stats.coffees < goal.coffees) return false;
      if (goal.kills && this.stats.kills < goal.kills) return false;
      if (goal.skills && this.stats.skills < goal.skills) return false;
      if (goal.hrKills && this.stats.hrKills < goal.hrKills) return false;
      return true;
    },

    next() {
      const ch = CHAPTERS[this.chapterIndex];
      hooks.say(ch.outro);
      this.clearMarks();
      this.paused = true;
      this.chapterIndex++;
      if (this.chapterIndex >= CHAPTERS.length) {
        this.active = false;
        hooks.onComplete && hooks.onComplete();
      } else {
        setTimeout(() => this.enter(), 2600);
      }
    },

    clearMarks() { this.mark0 = this.mark1 = this.mark2 = false; },
    reset() { this.active=false; this.chapterIndex=0; this.clearMarks(); this.timer=0; },
  };
  return d;
}
