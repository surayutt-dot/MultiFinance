/**
 * Real-time Classroom Multiplayer Sync Manager (Firebase Realtime Database Edition)
 *
 * ออกแบบเพื่อรองรับ 30 - 90+ กลุ่มพร้อมกันโดยไม่มีปัญหาเขียนทับข้อมูล (Zero Race Condition):
 * - แยก Path รายทีม: rooms/{roomCode}/teams/{teamId} และ decisions/{month}/{teamId}
 * - ฝั่งนิสิต subscribe เฉพาะ meta + ข้อมูลทีมตัวเอง + รายงานทีมตัวเอง (ประหยัดแบนด์วิดท์มือถือ)
 * - ฝั่งอาจารย์ใช้ atomic multi-path update เมื่อเปลี่ยนเฟสและปิดงบประมวลผล
 * - รองรับ Refresh / หลุดแล้วเข้าห้องเดิมได้อัตโนมัติผ่าน localStorage session
 * - มี Local Fallback (BroadcastChannel + localStorage) สำหรับทดสอบบนเครื่องเดียวหากยังไม่ได้ใส่ Firebase Config
 */

class RealtimeManager {
  constructor() {
    this.roomCode = null;
    this.role = null; // 'teacher' | 'student'
    this.teamId = null;
    this.teamName = null;

    this.db = null;
    this.useFirebase = false;
    this.listeners = []; // Active Firebase refs/callbacks to clean up on re-init
    this.reportListenerRef = null;
    this.reportListenerMonth = null;

    this.onStateChangeCallbacks = [];
    this.onConnectionChangeCallbacks = [];

    this.STORAGE_KEY = 'MB_GAME_ROOM_DATA_';
    this.TEACHER_ROOM_KEY = 'MB_TEACHER_ACTIVE_ROOM';
    this.STUDENT_SESSION_KEY = 'MB_STUDENT_SESSION';
    this.channel = null;

    // In-memory assembled state (authoritative cache)
    this.state = null;

    this._initFirebaseApp();
  }

  _initFirebaseApp() {
    const cfg = window.FIREBASE_CONFIG;
    if (
      typeof firebase !== 'undefined' &&
      cfg &&
      cfg.databaseURL &&
      cfg.databaseURL.trim() !== '' &&
      cfg.apiKey &&
      cfg.apiKey.trim() !== ''
    ) {
      try {
        if (!firebase.apps || firebase.apps.length === 0) {
          firebase.initializeApp(cfg);
        }
        this.db = firebase.database();
        this.useFirebase = true;

        // Monitor real Firebase connection status
        this.db.ref('.info/connected').on('value', (snap) => {
          const connected = !!snap.val();
          this._notifyConnection(connected ? 'connected' : 'reconnecting');
        });
      } catch (err) {
        console.error('Firebase init failed, falling back to local mode:', err);
        this.useFirebase = false;
        this._notifyConnection('local');
      }
    } else {
      this.useFirebase = false;
      this._notifyConnection('local');
    }
  }

  isFirebaseActive() {
    return this.useFirebase;
  }

  onConnectionChange(callback) {
    if (typeof callback === 'function') {
      this.onConnectionChangeCallbacks.push(callback);
      callback(this.useFirebase ? 'connecting' : 'local');
    }
  }

  _notifyConnection(status) {
    this.onConnectionChangeCallbacks.forEach((cb) => {
      try { cb(status); } catch (e) {}
    });
  }

  onStateChange(callback) {
    if (typeof callback === 'function') {
      this.onStateChangeCallbacks.push(callback);
    }
  }

  _notifyCallbacks(data) {
    if (!data) return;
    this.onStateChangeCallbacks.forEach((cb) => {
      try { cb(data); } catch (e) {}
    });
  }

  _detachListeners() {
    this.listeners.forEach(({ ref, eventType, handler }) => {
      try { ref.off(eventType, handler); } catch (e) {}
    });
    this.listeners = [];

    if (this.reportListenerRef) {
      try { this.reportListenerRef.off(); } catch (e) {}
      this.reportListenerRef = null;
      this.reportListenerMonth = null;
    }

    if (this.channel) {
      try { this.channel.close(); } catch (e) {}
      this.channel = null;
    }
  }

  // =========================================================
  // Session Persistence Helpers (Refresh / Reconnect Recovery)
  // =========================================================

  getSavedTeacherRoom() {
    try {
      return localStorage.getItem(this.TEACHER_ROOM_KEY) || null;
    } catch (e) {
      return null;
    }
  }

  saveTeacherRoom(roomCode) {
    try {
      localStorage.setItem(this.TEACHER_ROOM_KEY, String(roomCode));
    } catch (e) {}
  }

  getSavedStudentSession() {
    try {
      const raw = localStorage.getItem(this.STUDENT_SESSION_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  saveStudentSession(roomCode, teamId, teamName) {
    try {
      localStorage.setItem(
        this.STUDENT_SESSION_KEY,
        JSON.stringify({ roomCode: String(roomCode), teamId, teamName })
      );
    } catch (e) {}
  }

  clearStudentSession() {
    try {
      localStorage.removeItem(this.STUDENT_SESSION_KEY);
    } catch (e) {}
  }

  // =========================================================
  // Room Initialization & Subscriptions
  // =========================================================

  async checkRoomExists(roomCode) {
    const code = String(roomCode).trim();
    if (!code) return false;

    if (this.useFirebase) {
      const snap = await this.db.ref(`rooms/${code}/meta`).once('value');
      return snap.exists();
    } else {
      const raw = localStorage.getItem(`${this.STORAGE_KEY}${code}`);
      return !!raw;
    }
  }

  async init(roomCode, role, teamInfo = {}, options = {}) {
    this._detachListeners();

    this.roomCode = String(roomCode).trim();
    this.role = role;
    this.teamId = teamInfo.teamId || `team_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    this.teamName = teamInfo.teamName || 'ทีมคาเฟ่ไร้ชื่อ';

    if (this.useFirebase) {
      if (this.role === 'teacher') {
        this.saveTeacherRoom(this.roomCode);
        await this._initTeacherFirebase(!!options.createNew);
      } else {
        this.saveStudentSession(this.roomCode, this.teamId, this.teamName);
        await this._initStudentFirebase();
      }
      return this.getRoomState();
    } else {
      return this._initLocalFallback(!!options.createNew);
    }
  }

  // --- Teacher Firebase Mode ---
  async _initTeacherFirebase(createNew) {
    const roomRef = this.db.ref(`rooms/${this.roomCode}`);

    if (createNew) {
      const initialData = {
        meta: {
          roomCode: this.roomCode,
          currentPhase: 'LOBBY',
          currentMonth: 1,
          createdAt: Date.now(),
          updatedAt: Date.now()
        },
        teams: {},
        decisions: {},
        reports: {},
        leaderboard: []
      };
      await roomRef.set(initialData);
    } else {
      const metaSnap = await roomRef.child('meta').once('value');
      if (!metaSnap.exists()) {
        await roomRef.set({
          meta: {
            roomCode: this.roomCode,
            currentPhase: 'LOBBY',
            currentMonth: 1,
            createdAt: Date.now(),
            updatedAt: Date.now()
          }
        });
      }
    }

    // Listen to entire room on Teacher projector (1 client only)
    const handler = (snap) => {
      const val = snap.val();
      if (!val || !val.meta) return;
      this.state = {
        roomCode: val.meta.roomCode || this.roomCode,
        currentPhase: val.meta.currentPhase || 'LOBBY',
        currentMonth: val.meta.currentMonth || 1,
        updatedAt: val.meta.updatedAt || Date.now(),
        teams: val.teams || {},
        decisions: val.decisions || {},
        reports: val.reports || {},
        leaderboard: val.leaderboard || []
      };
      this._notifyCallbacks(this.state);
    };

    roomRef.on('value', handler);
    this.listeners.push({ ref: roomRef, eventType: 'value', handler });

    // Initial snapshot for immediate return
    const firstSnap = await roomRef.once('value');
    handler(firstSnap);
  }

  // --- Student Firebase Mode (Lightweight Scoped Subscriptions) ---
  async _initStudentFirebase() {
    this.state = {
      roomCode: this.roomCode,
      currentPhase: 'LOBBY',
      currentMonth: 1,
      updatedAt: Date.now(),
      teams: {},
      decisions: {},
      reports: {},
      leaderboard: []
    };

    const metaRef = this.db.ref(`rooms/${this.roomCode}/meta`);
    const teamRef = this.db.ref(`rooms/${this.roomCode}/teams/${this.teamId}`);

    const metaHandler = (snap) => {
      const meta = snap.val();
      if (!meta) return;
      this.state.roomCode = meta.roomCode || this.roomCode;
      this.state.currentPhase = meta.currentPhase || 'LOBBY';
      this.state.currentMonth = meta.currentMonth || 1;
      this.state.updatedAt = meta.updatedAt || Date.now();

      // Subscribe only to THIS team's report for the current month when needed
      if (this.state.currentPhase === 'ROUND_RESULT') {
        this._subscribeStudentReport(this.state.currentMonth);
      }

      this._notifyCallbacks({ ...this.state });
    };

    const teamHandler = (snap) => {
      const teamData = snap.val();
      if (teamData) {
        this.state.teams[this.teamId] = teamData;
        this._notifyCallbacks({ ...this.state });
      }
    };

    metaRef.on('value', metaHandler);
    teamRef.on('value', teamHandler);
    this.listeners.push({ ref: metaRef, eventType: 'value', handler: metaHandler });
    this.listeners.push({ ref: teamRef, eventType: 'value', handler: teamHandler });

    // Wait for initial meta & team state
    const [metaSnap, teamSnap] = await Promise.all([
      metaRef.once('value'),
      teamRef.once('value')
    ]);
    if (metaSnap.val()) metaHandler(metaSnap);
    if (teamSnap.val()) teamHandler(teamSnap);
  }

  _subscribeStudentReport(monthNumber) {
    if (!this.useFirebase || !monthNumber) return;
    if (this.reportListenerMonth === monthNumber && this.reportListenerRef) return;

    if (this.reportListenerRef) {
      try { this.reportListenerRef.off(); } catch (e) {}
    }

    this.reportListenerMonth = monthNumber;
    const ref = this.db.ref(`rooms/${this.roomCode}/reports/${monthNumber}/${this.teamId}`);
    this.reportListenerRef = ref;

    ref.on('value', (snap) => {
      const report = snap.val();
      if (report) {
        if (!this.state.reports) this.state.reports = {};
        if (!this.state.reports[monthNumber]) this.state.reports[monthNumber] = {};
        this.state.reports[monthNumber][this.teamId] = report;
        this._notifyCallbacks({ ...this.state });
      }
    });
  }

  // --- Local Fallback Mode (Same-Device Testing Only) ---
  _initLocalFallback(createNew) {
    try {
      this.channel = new BroadcastChannel(`mb_room_${this.roomCode}`);
      this.channel.onmessage = (event) => {
        if (event.data) {
          this.state = event.data;
          this._notifyCallbacks(this.state);
        }
      };
    } catch (e) {}

    window.addEventListener('storage', (e) => {
      if (e.key === `${this.STORAGE_KEY}${this.roomCode}` && e.newValue) {
        try {
          this.state = JSON.parse(e.newValue);
          this._notifyCallbacks(this.state);
        } catch (err) {}
      }
    });

    if (this.role === 'teacher') {
      this.saveTeacherRoom(this.roomCode);
      let roomData = (!createNew && this._getLocalState()) || {
        roomCode: this.roomCode,
        currentPhase: 'LOBBY',
        currentMonth: 1,
        teams: {},
        decisions: {},
        reports: {},
        leaderboard: [],
        updatedAt: Date.now()
      };
      this.state = roomData;
      this._saveLocalState(roomData);
    } else {
      this.saveStudentSession(this.roomCode, this.teamId, this.teamName);
      this.state = this._getLocalState() || {
        roomCode: this.roomCode,
        currentPhase: 'LOBBY',
        currentMonth: 1,
        teams: {},
        decisions: {},
        reports: {},
        leaderboard: [],
        updatedAt: Date.now()
      };
    }

    return this.getRoomState();
  }

  _getLocalState() {
    try {
      const raw = localStorage.getItem(`${this.STORAGE_KEY}${this.roomCode}`);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  _saveLocalState(roomData) {
    roomData.updatedAt = Date.now();
    this.state = roomData;
    try {
      localStorage.setItem(`${this.STORAGE_KEY}${this.roomCode}`, JSON.stringify(roomData));
    } catch (e) {}
    if (this.channel) {
      try { this.channel.postMessage(roomData); } catch (e) {}
    }
    this._notifyCallbacks(roomData);
  }

  // =========================================================
  // State Getters & Manual Refresh
  // =========================================================

  getRoomState() {
    if (this.useFirebase) {
      return this.state;
    }
    return this._getLocalState() || this.state;
  }

  async forceRefresh() {
    if (this.useFirebase && this.roomCode) {
      if (this.role === 'teacher') {
        const snap = await this.db.ref(`rooms/${this.roomCode}`).once('value');
        const val = snap.val();
        if (val && val.meta) {
          this.state = {
            roomCode: val.meta.roomCode || this.roomCode,
            currentPhase: val.meta.currentPhase || 'LOBBY',
            currentMonth: val.meta.currentMonth || 1,
            updatedAt: val.meta.updatedAt || Date.now(),
            teams: val.teams || {},
            decisions: val.decisions || {},
            reports: val.reports || {},
            leaderboard: val.leaderboard || []
          };
          this._notifyCallbacks(this.state);
        }
      }
      return this.state;
    } else {
      const local = this._getLocalState();
      if (local) {
        this.state = local;
        this._notifyCallbacks(local);
      }
      return local;
    }
  }

  // =========================================================
  // Student Actions (Write ONLY to own paths -> Zero Conflict)
  // =========================================================

  async registerStudentTeam(equityChoiceId = 'low', debtAmount = 100000) {
    const existingTeam = this.state && this.state.teams ? this.state.teams[this.teamId] : null;

    // If reconnecting to an already-registered team, keep existing financial data
    if (existingTeam && existingTeam.joinedAt) {
      return existingTeam;
    }

    const defaultStock = 1000;
    const ingCfg = window.MULTIPLAYER_CONFIG.ingredients || {
      coffee: { unitCost: 9 },
      milk: { unitCost: 6 },
      sugar: { unitCost: 3 }
    };
    const defaultInvValue =
      defaultStock * (ingCfg.coffee.unitCost + ingCfg.milk.unitCost + ingCfg.sugar.unitCost);

    const teamObj = {
      teamId: this.teamId,
      teamName: this.teamName,
      joinedAt: Date.now(),
      equityChoiceId: equityChoiceId || 'low',
      debtAmount: debtAmount || 100000,
      fixedAssetsCost: 60000,
      equipmentAsset: null,
      renovationAsset: null,
      cash: 122000,
      inventory: {
        coffee: defaultStock,
        milk: defaultStock,
        sugar: defaultStock
      },
      inventoryUnits: defaultStock,
      inventoryValue: defaultInvValue,
      initialEquity: 100000,
      retainedEarnings: 0,
      assetSetupComplete: false,
      readyForRound: false
    };

    if (this.useFirebase) {
      await this.db.ref(`rooms/${this.roomCode}/teams/${this.teamId}`).set(teamObj);
      if (!this.state.teams) this.state.teams = {};
      this.state.teams[this.teamId] = teamObj;
      this._notifyCallbacks({ ...this.state });
    } else {
      const roomState = this._getLocalState() || this.state;
      if (!roomState.teams) roomState.teams = {};
      roomState.teams[this.teamId] = teamObj;
      this._saveLocalState(roomState);
    }

    return teamObj;
  }

  async submitAssetSetup(equityChoiceId, debtAmount, selectedEqId, selectedRenId, initStock) {
    const eqCatalog = window.MULTIPLAYER_CONFIG.assetCatalog.equipment;
    const renCatalog = window.MULTIPLAYER_CONFIG.assetCatalog.renovation;
    const ingCfg = window.MULTIPLAYER_CONFIG.ingredients || {
      coffee: { unitCost: 9 },
      milk: { unitCost: 6 },
      sugar: { unitCost: 3 }
    };

    const eq = eqCatalog.find((e) => e.id === selectedEqId) || eqCatalog[0];
    const ren = renCatalog.find((r) => r.id === selectedRenId) || renCatalog[0];

    // Support both object { coffee, milk, sugar } and legacy number
    const coffeeUnits = typeof initStock === 'object' ? Math.max(0, parseInt(initStock.coffee) || 0) : Math.max(0, parseInt(initStock) || 1000);
    const milkUnits   = typeof initStock === 'object' ? Math.max(0, parseInt(initStock.milk) || 0)   : coffeeUnits;
    const sugarUnits  = typeof initStock === 'object' ? Math.max(0, parseInt(initStock.sugar) || 0)  : coffeeUnits;

    const eqPrice = eq.price;
    const renPrice = ren.price;
    const inventoryCost =
      (coffeeUnits * ingCfg.coffee.unitCost) +
      (milkUnits * ingCfg.milk.unitCost) +
      (sugarUnits * ingCfg.sugar.unitCost);

    const equityConfig =
      window.MULTIPLAYER_CONFIG.equityOptions.find((e) => e.id === equityChoiceId) ||
      window.MULTIPLAYER_CONFIG.equityOptions[0];
    const initialCash = equityConfig.amount + debtAmount;

    const totalSpent = eqPrice + renPrice + inventoryCost;
    if (totalSpent > initialCash) {
      return { success: false, message: 'เงินสดไม่เพียงพอสำหรับการซื้อสินทรัพย์และวัตถุดิบเหล่านี้' };
    }

    const teamUpdates = {
      teamId: this.teamId,
      teamName: this.teamName,
      equityChoiceId,
      debtAmount,
      equipmentAsset: eq,
      renovationAsset: ren,
      fixedAssetsCost: eqPrice + renPrice,
      cash: initialCash - totalSpent,
      inventory: {
        coffee: coffeeUnits,
        milk: milkUnits,
        sugar: sugarUnits
      },
      inventoryUnits: Math.min(coffeeUnits, milkUnits, sugarUnits),
      inventoryValue: inventoryCost,
      initialEquity: equityConfig.amount,
      retainedEarnings: 0,
      assetSetupComplete: true
    };

    if (this.useFirebase) {
      await this.db.ref(`rooms/${this.roomCode}/teams/${this.teamId}`).update(teamUpdates);
      if (!this.state.teams) this.state.teams = {};
      this.state.teams[this.teamId] = { ...(this.state.teams[this.teamId] || {}), ...teamUpdates };
      this._notifyCallbacks({ ...this.state });
      return { success: true, team: this.state.teams[this.teamId] };
    } else {
      const roomState = this._getLocalState() || this.state;
      if (!roomState.teams) roomState.teams = {};
      roomState.teams[this.teamId] = { ...(roomState.teams[this.teamId] || {}), ...teamUpdates };
      this._saveLocalState(roomState);
      return { success: true, team: roomState.teams[this.teamId] };
    }
  }

  async submitMonthlyDecision(monthNumber, decisions) {
    const decisionPayload = {
      ...decisions,
      submittedAt: Date.now()
    };

    if (this.useFirebase) {
      const updates = {};
      updates[`decisions/${monthNumber}/${this.teamId}`] = decisionPayload;
      updates[`teams/${this.teamId}/readyForRound`] = true;

      await this.db.ref(`rooms/${this.roomCode}`).update(updates);

      if (!this.state.decisions) this.state.decisions = {};
      if (!this.state.decisions[monthNumber]) this.state.decisions[monthNumber] = {};
      this.state.decisions[monthNumber][this.teamId] = decisionPayload;
      if (this.state.teams && this.state.teams[this.teamId]) {
        this.state.teams[this.teamId].readyForRound = true;
      }
      this._notifyCallbacks({ ...this.state });
    } else {
      const roomState = this._getLocalState() || this.state;
      if (!roomState.decisions) roomState.decisions = {};
      if (!roomState.decisions[monthNumber]) roomState.decisions[monthNumber] = {};
      roomState.decisions[monthNumber][this.teamId] = decisionPayload;
      if (roomState.teams && roomState.teams[this.teamId]) {
        roomState.teams[this.teamId].readyForRound = true;
      }
      this._saveLocalState(roomState);
    }

    return true;
  }

  // =========================================================
  // Teacher Actions (Atomic Multi-Path Updates)
  // =========================================================

  async updatePhase(newPhase, currentMonth = null) {
    const roomState = this.getRoomState();
    if (!roomState) return;

    const targetMonth = currentMonth !== null ? currentMonth : roomState.currentMonth;

    if (this.useFirebase) {
      const updates = {};
      updates['meta/currentPhase'] = newPhase;
      updates['meta/currentMonth'] = targetMonth;
      updates['meta/updatedAt'] = Date.now();

      if (newPhase === 'MONTHLY_DECISION') {
        Object.keys(roomState.teams || {}).forEach((tId) => {
          updates[`teams/${tId}/readyForRound`] = false;
        });
      }

      await this.db.ref(`rooms/${this.roomCode}`).update(updates);
    } else {
      roomState.currentPhase = newPhase;
      roomState.currentMonth = targetMonth;
      if (newPhase === 'MONTHLY_DECISION') {
        Object.keys(roomState.teams || {}).forEach((tId) => {
          roomState.teams[tId].readyForRound = false;
        });
      }
      this._saveLocalState(roomState);
    }
  }

  async saveRoundResults(processedState) {
    const monthNumber = processedState.currentMonth;

    if (this.useFirebase) {
      const updates = {};
      updates['meta/currentPhase'] = 'ROUND_RESULT';
      updates['meta/updatedAt'] = Date.now();
      updates[`reports/${monthNumber}`] =
        (processedState.reports && processedState.reports[monthNumber]) || {};
      updates['leaderboard'] = processedState.leaderboard || [];

      // Update each team's updated financial state cleanly
      Object.keys(processedState.teams || {}).forEach((tId) => {
        updates[`teams/${tId}`] = processedState.teams[tId];
      });

      await this.db.ref(`rooms/${this.roomCode}`).update(updates);
    } else {
      processedState.currentPhase = 'ROUND_RESULT';
      this._saveLocalState(processedState);
    }
  }
}

window.RealtimeManager = RealtimeManager;
