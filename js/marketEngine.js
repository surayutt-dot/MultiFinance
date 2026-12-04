/**
 * Competitive Multiplayer Market Engine
 * Calculates Cross-Elasticity Market Share, 3-Ingredient Bottleneck Inventory (Coffee/Milk/Sugar),
 * Balanced Financial Statements, and Personalized Strengths/Weaknesses Analysis for All Teams.
 */

class MultiplayerMarketEngine {
  static processRound(roomState) {
    const monthNumber = roomState.currentMonth;
    const teams = roomState.teams || {};
    const teamIds = Object.keys(teams);

    if (teamIds.length === 0) return roomState;

    const cfg = window.MULTIPLAYER_CONFIG;
    const ingCfg = cfg.ingredients;
    const decisions = (roomState.decisions && roomState.decisions[monthNumber]) ? roomState.decisions[monthNumber] : {};
    const marketEvent = cfg.marketEvents.find(e => e.month === monthNumber) || {
      title: "เดือนปกติ", description: "บรรยากาศการแข่งขันตามปกติ", demandMultiplier: 1.0, extraCost: 0
    };

    // 1. Calculate Individual Team Attractiveness Scores & Initial Demand
    let totalClassroomScore = 0;
    const teamScores = {};

    teamIds.forEach(tId => {
      const team = teams[tId];
      const dec = decisions[tId] || {
        price: 55,
        marketingBudget: 2000,
        staffCount: 1,
        buyCoffee: 800,
        buyMilk: 800,
        buySugar: 800,
        debtRepayment: 0
      };

      const price = Math.min(200, Math.max(10, parseInt(dec.price) || 55));
      const mkt = Math.max(0, parseInt(dec.marketingBudget) || 0);
      const stf = Math.max(0, parseInt(dec.staffCount) || 0);
      const fixedAssetCost = team.fixedAssetsCost || 60000;

      let strategyAdvantage = 1.0;
      if (price <= 55) {
        strategyAdvantage = 1.18; // Mass Market volume bonus for affordable prices
      } else if (price <= 80) {
        if (fixedAssetCost >= 120000) {
          strategyAdvantage = 1.08; // Premium store appeal at mid-high price
        } else if (fixedAssetCost >= 80000) {
          strategyAdvantage = 1.05; // Modern store appeal at mid-high price
        }
      } else if (price > 80) {
        if (fixedAssetCost < 80000) {
          strategyAdvantage = Math.max(0.35, 1.0 - ((price - 80) / 120) * 0.65); // Budget setup price penalty
        } else if (fixedAssetCost < 120000) {
          strategyAdvantage = Math.max(0.65, 1.0 - ((price - 80) / 160) * 0.35); // Mid setup mild penalty above 80
        } else {
          strategyAdvantage = 1.25; // Premium setup bonus
        }
      }

      const priceFact = Math.pow(50 / price, 0.70) * strategyAdvantage;
      const mktFact = 1 + Math.min(0.6, (mkt / 10000) * 0.35);
      const stfFact = Math.min(1.3, 0.7 + (stf * 0.2));

      const score = Math.max(0.1, priceFact * mktFact * stfFact);
      teamScores[tId] = score;
      totalClassroomScore += score;
    });

    // Total Potential Customer Demand in Classroom (1,000 cups baseline per team)
    const baseDemandPerTeam = cfg.baseDemandPerTeam || 1000;
    const totalClassroomDemandPool = Math.round(baseDemandPerTeam * teamIds.length * marketEvent.demandMultiplier);
    const avgSharePct = 100 / teamIds.length;

    // 2. Distribute Market Share & Initial Cup Demand
    const teamDemands = {};
    teamIds.forEach(tId => {
      const share = totalClassroomScore > 0 ? (teamScores[tId] / totalClassroomScore) : (1 / teamIds.length);
      teamDemands[tId] = Math.round(totalClassroomDemandPool * share);
    });

    // 3. Process Each Team's Financial Results for the Round
    const roundReports = {};

    teamIds.forEach(tId => {
      const team = teams[tId];
      const submittedDec = decisions[tId];
      const dec = submittedDec || {
        price: 55,
        marketingBudget: 2000,
        staffCount: 1,
        buyCoffee: 800,
        buyMilk: 800,
        buySugar: 800,
        debtRepayment: 0
      };

      const price = Math.min(200, Math.max(10, parseInt(dec.price) || 55));
      const mkt = Math.max(0, parseInt(dec.marketingBudget) || 0);
      const stf = Math.max(0, parseInt(dec.staffCount) || 0);
      const debtRepayment = Math.max(0, parseInt(dec.debtRepayment) || 0);

      // Initialize 3-ingredient inventory (backwards-compatible if legacy team)
      const fallbackUnits = team.inventoryUnits || 0;
      if (!team.inventory) {
        team.inventory = {
          coffee: fallbackUnits,
          milk: fallbackUnits,
          sugar: fallbackUnits
        };
      }

      // Order 3 separate ingredients (Allow 0 if student intentionally uses existing stock)
      const buyCoffee = submittedDec ? Math.max(0, parseInt(dec.buyCoffee) || 0) : 800;
      const buyMilk   = submittedDec ? Math.max(0, parseInt(dec.buyMilk) || 0)   : 800;
      const buySugar  = submittedDec ? Math.max(0, parseInt(dec.buySugar) || 0)  : 800;

      const stockPurchaseCost =
        (buyCoffee * ingCfg.coffee.unitCost) +
        (buyMilk   * ingCfg.milk.unitCost) +
        (buySugar  * ingCfg.sugar.unitCost);

      team.inventory.coffee = Math.max(0, (team.inventory.coffee || 0) + buyCoffee);
      team.inventory.milk   = Math.max(0, (team.inventory.milk || 0)   + buyMilk);
      team.inventory.sugar  = Math.max(0, (team.inventory.sugar || 0)  + buySugar);
      team.cash -= stockPurchaseCost;

      // Max capacity constraint from coffee machine
      const maxCapacity = team.equipmentAsset ? team.equipmentAsset.capacity : 2000;
      const rawDemand = teamDemands[tId] || 0;
      const potentialDemand = Math.max(0, Math.min(rawDemand, maxCapacity * 1.25));
      const capacityShortage = Math.max(0, rawDemand - potentialDemand);

      // Bottleneck check across Coffee, Milk, Sugar (1 cup needs 1 of each)
      const availableBrewable = Math.min(team.inventory.coffee, team.inventory.milk, team.inventory.sugar);
      const cupsSold = Math.max(0, Math.min(potentialDemand, availableBrewable));
      const inventoryShortage = Math.max(0, potentialDemand - cupsSold);

      // Identify the exact limiting ingredient(s) that caused the bottleneck
      const bottleneckIngredients = [];
      if (inventoryShortage > 0) {
        if (team.inventory.coffee <= availableBrewable) bottleneckIngredients.push('เมล็ดกาแฟ');
        if (team.inventory.milk <= availableBrewable) bottleneckIngredients.push('นมสด');
        if (team.inventory.sugar <= availableBrewable) bottleneckIngredients.push('น้ำตาล/ไซรัป');
      }

      // Revenue & COGS
      const cogsUnit = cfg.cogsPerUnit; // 9 + 6 + 3 = 18
      const revenue = Math.max(0, cupsSold * price);
      const cogs = Math.max(0, cupsSold * cogsUnit);
      const grossProfit = revenue - cogs;

      // Deduct sold ingredients & recalculate exact Inventory Asset Value
      team.inventory.coffee = Math.max(0, team.inventory.coffee - cupsSold);
      team.inventory.milk   = Math.max(0, team.inventory.milk - cupsSold);
      team.inventory.sugar  = Math.max(0, team.inventory.sugar - cupsSold);

      team.inventoryUnits = Math.min(team.inventory.coffee, team.inventory.milk, team.inventory.sugar);
      team.inventoryValue =
        (team.inventory.coffee * ingCfg.coffee.unitCost) +
        (team.inventory.milk   * ingCfg.milk.unitCost) +
        (team.inventory.sugar  * ingCfg.sugar.unitCost);

      // Operating Expenses
      const rent = cfg.baseRent; // 12,000
      const staffSalary = stf * cfg.salaryPerStaff; // 10,000 / staff
      const utilities = cfg.utilitiesBase + marketEvent.extraCost;
      const marketing = mkt;
      const totalOpEx = rent + staffSalary + utilities + marketing;

      // Depreciation
      const eqDep = team.equipmentAsset ? Math.round(team.equipmentAsset.price / team.equipmentAsset.depLifeMonths) : 1458;
      const renDep = team.renovationAsset ? Math.round(team.renovationAsset.price / team.renovationAsset.depLifeMonths) : 1041;
      const monthlyDepreciation = eqDep + renDep;

      // Interest Expense (1.5% monthly on bank debt)
      const bankLoan = team.debtAmount || 0;
      const interestExpense = Math.round(bankLoan * cfg.bankInterestRateMonthly);

      // Income Statement Summary
      const operatingProfit = grossProfit - totalOpEx;
      const profitBeforeTax = operatingProfit - monthlyDepreciation - interestExpense;
      const netProfit = profitBeforeTax;

      // Cash Flow Adjustments
      team.cash += revenue;
      team.cash -= totalOpEx;
      team.cash -= interestExpense;

      // Debt Principal Repayment
      let actualDebtRepayment = 0;
      if (debtRepayment > 0 && bankLoan > 0 && team.cash > 0) {
        actualDebtRepayment = Math.min(debtRepayment, bankLoan, team.cash);
        team.cash -= actualDebtRepayment;
        team.debtAmount -= actualDebtRepayment;
      }

      // Balance Sheet & Retained Earnings Linkage (100% Balanced Accounting)
      if (!team.retainedEarnings) team.retainedEarnings = 0;
      team.retainedEarnings += netProfit;

      const displayCash = Math.max(0, team.cash);
      const overdraftDebt = team.cash < 0 ? Math.abs(team.cash) : 0;

      const currentAssetsSubtotal = displayCash + team.inventoryValue;
      const fixedAssetsNet = Math.max(0, team.fixedAssetsCost - (monthlyDepreciation * monthNumber));
      const totalAssets = currentAssetsSubtotal + fixedAssetsNet;

      const bankLoanDebt = Math.max(0, team.debtAmount);
      const totalLiabilities = bankLoanDebt + overdraftDebt;
      const totalEquity = team.initialEquity + team.retainedEarnings;
      const totalLiabilitiesAndEquity = totalLiabilities + totalEquity;

      // Financial Ratios
      const marketShareNum = totalClassroomDemandPool > 0 ? (rawDemand / totalClassroomDemandPool) * 100 : 0;
      const grossMarginPct = revenue > 0 ? (grossProfit / revenue) * 100 : 0;
      const opexRatioPct = revenue > 0 ? (totalOpEx / revenue) * 100 : 100;
      const roe = team.initialEquity > 0 ? ((totalEquity - team.initialEquity) / team.initialEquity) * 100 : 0;
      const deRatio = totalEquity > 0 ? (totalLiabilities / totalEquity) : 0;
      const currentRatio = totalLiabilities > 0 ? (currentAssetsSubtotal / totalLiabilities) : 99;

      // 4. Generate Personalized Strengths & Weaknesses Analysis
      const analysis = MultiplayerMarketEngine._generateTeamAnalysis({
        price,
        mkt,
        stf,
        fixedAssetCost: team.fixedAssetsCost || 60000,
        rawDemand,
        cupsSold,
        inventoryShortage,
        capacityShortage,
        bottleneckIngredients,
        inventory: { ...team.inventory },
        inventoryValue: team.inventoryValue,
        revenue,
        grossProfit,
        grossMarginPct,
        totalOpEx,
        opexRatioPct,
        interestExpense,
        netProfit,
        rawCash: team.cash,
        overdraftDebt,
        deRatio,
        roe,
        marketShareNum,
        avgSharePct,
        cogsUnit
      });

      const report = {
        month: monthNumber,
        teamId: tId,
        teamName: team.teamName,
        marketEvent,
        decisions: { ...dec, buyCoffee, buyMilk, buySugar },
        demand: rawDemand,
        cupsSold,
        inventoryShortage,
        bottleneckIngredients,
        marketShare: marketShareNum.toFixed(1),
        incomeStatement: {
          revenue,
          cogs,
          grossProfit,
          operatingExpenses: {
            rent,
            staffSalary,
            utilities,
            marketing,
            totalOpEx
          },
          depreciation: monthlyDepreciation,
          interestExpense,
          netProfit
        },
        balanceSheet: {
          cash: displayCash,
          rawCash: team.cash,
          overdraftDebt,
          inventory: { ...team.inventory },
          inventoryValue: team.inventoryValue,
          inventoryUnits: team.inventoryUnits,
          fixedAssetsNet,
          totalAssets,
          debtAmount: bankLoanDebt,
          totalLiabilities,
          initialEquity: team.initialEquity,
          retainedEarnings: team.retainedEarnings,
          totalEquity,
          totalLiabilitiesAndEquity,
          balanceCheck: Math.abs(totalAssets - totalLiabilitiesAndEquity) < 1
        },
        ratios: {
          roe: roe.toFixed(1),
          deRatio: deRatio.toFixed(2),
          currentRatio: currentRatio.toFixed(2),
          grossMarginPct: grossMarginPct.toFixed(1)
        },
        analysis
      };

      roundReports[tId] = report;
    });

    // 5. Update Room State with Results & Leaderboard Rankings
    if (!roomState.reports) roomState.reports = {};
    roomState.reports[monthNumber] = roundReports;

    const leaderboard = Object.keys(teams).map(tId => {
      const team = teams[tId];
      const totalEquity = team.initialEquity + (team.retainedEarnings || 0);
      const roe = team.initialEquity > 0 ? ((totalEquity - team.initialEquity) / team.initialEquity) * 100 : 0;
      const lastReport = roundReports[tId] || null;

      return {
        teamId: tId,
        teamName: team.teamName,
        cash: team.cash,
        netWorth: totalEquity,
        netWorthGrowth: totalEquity - team.initialEquity,
        roe: roe.toFixed(1),
        revenue: lastReport ? lastReport.incomeStatement.revenue : 0,
        netProfit: lastReport ? lastReport.incomeStatement.netProfit : 0,
        debtAmount: team.debtAmount
      };
    }).sort((a, b) => b.netWorth - a.netWorth);

    roomState.leaderboard = leaderboard;
    return roomState;
  }

  static _generateTeamAnalysis(m) {
    const strengths = [];
    const weaknesses = [];
    const tips = [];

    // --- Strengths ---
    if (m.netProfit > 10000) {
      strengths.push(`ทำกำไรสุทธิได้แข็งแกร่ง (+฿${m.netProfit.toLocaleString()}) สะท้อนการตั้งราคาและคุมต้นทุนที่ดี`);
    } else if (m.netProfit > 0) {
      strengths.push(`ธุรกิจมีกำไรสุทธิเป็นบวก (+฿${m.netProfit.toLocaleString()}) สามารถสร้างกำไรสะสมเพิ่มทุนได้`);
    }

    if (m.marketShareNum >= m.avgSharePct * 1.12) {
      strengths.push(`แย่งส่วนแบ่งตลาดได้สูงกว่าค่าเฉลี่ยห้อง (${m.marketShareNum.toFixed(1)}% เทียบค่าเฉลี่ย ${m.avgSharePct.toFixed(1)}%)`);
    }

    if (m.grossMarginPct >= 65 && m.cupsSold > 0) {
      strengths.push(`อัตรากำไรขั้นต้นสูง (${m.grossMarginPct.toFixed(1)}%) มีส่วนต่างราคาขายต่อแก้วคุ้มค่า`);
    }

    const maxLeftover = Math.max(m.inventory.coffee, m.inventory.milk, m.inventory.sugar);
    const minLeftover = Math.min(m.inventory.coffee, m.inventory.milk, m.inventory.sugar);
    const stockImbalance = maxLeftover - minLeftover;

    if (m.inventoryShortage === 0 && maxLeftover <= 600 && stockImbalance <= 300) {
      strengths.push(`บริหารสต็อก 3 วัตถุดิบได้สมดุลมาก ขายได้ครบทุกออเดอร์และไม่มีเงินจมในสต็อก`);
    }

    if (m.overdraftDebt === 0 && m.deRatio <= 0.8) {
      strengths.push(`โครงสร้างการเงินมั่นคง สภาพคล่องเงินสดดี และมีภาระหนี้ต่ำ (D/E ${m.deRatio.toFixed(2)} เท่า)`);
    }

    // --- Weaknesses ---
    if (m.capacityShortage > 0) {
      weaknesses.push(`กำลังผลิตเครื่องชงไม่พอ: พลาดออเดอร์ไป ${m.capacityShortage.toLocaleString()} แก้ว เพราะเครื่องชงผลิตเต็มเพดานแล้ว`);
      tips.push(`เนื่องจากกำลังผลิตเครื่องชงเต็มเพดาน ลองปรับราคาขายขึ้นเล็กน้อยเพื่อเพิ่มกำไรต่อแก้วแทนการเน้นปริมาณ`);
    }

    if (m.inventoryShortage > 0) {
      const lostRev = m.inventoryShortage * m.price;
      const missingText = m.bottleneckIngredients.length > 0 ? m.bottleneckIngredients.join(', ') : 'วัตถุดิบ';
      weaknesses.push(`สต็อกคอขวด: ขาด ${missingText} ทำให้พลาดออเดอร์ไป ${m.inventoryShortage.toLocaleString()} แก้ว (เสียโอกาสทำรายได้ ~฿${lostRev.toLocaleString()})`);
      tips.push(`รอบหน้าควรสั่ง ${missingText} ให้สมดุลกับวัตถุดิบตัวอื่นและใกล้เคียงยอดออเดอร์ (~${m.rawDemand.toLocaleString()} แก้ว)`);
    }

    if (stockImbalance >= 400) {
      weaknesses.push(`สต็อกวัตถุดิบไม่สมดุล (กาแฟเหลือ ${m.inventory.coffee} / นมเหลือ ${m.inventory.milk} / น้ำตาลเหลือ ${m.inventory.sugar}) ทำให้เงินสดจมในของที่ชงไม่ได้`);
      tips.push(`เช็กยอดคงเหลือก่อนสั่งซื้อรอบหน้า ไม่จำเป็นต้องสั่งเพิ่มในวัตถุดิบที่ยังเหลือเยอะ`);
    } else if (maxLeftover > 1200) {
      weaknesses.push(`สต็อกค้างคลังสูงเกินไป (มูลค่าจม ฿${m.inventoryValue.toLocaleString()}) ทำให้เงินสดหมุนเวียนลดลง`);
      tips.push(`ลดปริมาณการสั่งวัตถุดิบรอบหน้าเพื่อระบายสต็อกเดิมและดึงเงินสดกลับคืน`);
    }

    if (m.netProfit < 0) {
      weaknesses.push(`เดือนนี้ขาดทุนสุทธิ (-฿${Math.abs(m.netProfit).toLocaleString()}) ทำให้กำไรสะสมและมูลค่าทุนลดลง`);
    }

    if (m.price < 48 && m.netProfit <= 5000) {
      weaknesses.push(`ตั้งราคาขายค่อนข้างต่ำ (฿${m.price}/แก้ว กำไรส่วนต่างเพียง ฿${m.price - m.cogsUnit}/แก้ว) อาจไม่คุ้มค่าเช่า ฿12,000 และค่าแรง`);
      tips.push(`ลองปรับราคาขายขึ้นในช่วง ฿52–65 เพื่อให้กำไรส่วนต่างต่อแก้วครอบคลุมค่าใช้จ่ายคงที่`);
    }

    if (m.price > 80 && m.fixedAssetCost < 120000) {
      weaknesses.push(`ตั้งราคาพรีเมียม (฿${m.price}/แก้ว) แต่ร้านยังเป็นแบบมาตรฐาน ทำให้เสียลูกค้าให้คู่แข่งจำนวนมาก`);
      tips.push(`ลดราคาขายให้อยู่ในช่วงที่เหมาะสมกับระดับร้าน (฿50–75) เพื่อดึงลูกค้ากลับมา`);
    }

    if (m.opexRatioPct > 65 && m.revenue > 0) {
      weaknesses.push(`ค่าใช้จ่ายดำเนินงาน (OPEX) สูงถึง ${m.opexRatioPct.toFixed(0)}% ของรายได้ (ค่าเช่า+ค่าแรง+การตลาด ฿${m.totalOpEx.toLocaleString()})`);
      if (m.stf >= 2) {
        tips.push(`พิจารณาปรับลดจำนวนพนักงาน (คนละ ฿10,000/เดือน) หรือลดงบโฆษณาให้สัมพันธ์กับยอดขาย`);
      }
    }

    if (m.overdraftDebt > 0) {
      weaknesses.push(`เงินสดติดลบ (เบิกเกินบัญชี ฿${m.overdraftDebt.toLocaleString()}) เสี่ยงสภาพคล่องตึงตัว`);
      tips.push(`ชะลอการสั่งสต็อกเกินจำเป็นและโฟกัสทำกำไรเงินสดให้กลับมาเป็นบวก`);
    } else if (m.deRatio > 1.5) {
      weaknesses.push(`ภาระหนี้สินต่อทุนสูง (D/E ${m.deRatio.toFixed(2)} เท่า) ต้องจ่ายดอกเบี้ยเดือนละ ฿${m.interestExpense.toLocaleString()}`);
      tips.push(`หากมีเงินสดเหลือเพียงพอ ควรทยอยชำระคืนเงินต้นเพื่อลดภาระดอกเบี้ย`);
    }

    // Fallback defaults if arrays are empty
    if (strengths.length === 0) {
      strengths.push(`ทีมยังประคองยอดขายได้ ${m.cupsSold.toLocaleString()} แก้ว และมีข้อมูลต้นทุนชัดเจนสำหรับปรับแผนรอบถัดไป`);
    }
    if (weaknesses.length === 0) {
      weaknesses.push(`ยังไม่พบจุดอ่อนวิกฤตในรอบนี้ แต่ต้องระวังการตัดราคาหรือแย่งส่วนแบ่งตลาดจากทีมคู่แข่งในเดือนถัดไป`);
    }
    if (tips.length === 0) {
      tips.push(`รักษาวินัยการสั่งสต็อกทั้ง 3 อย่างให้พอดีกับเหตุการณ์ตลาดเดือนหน้า และบริหารเงินสดให้มีประสิทธิภาพ`);
    }

    return {
      strengths: strengths.slice(0, 3),
      weaknesses: weaknesses.slice(0, 3),
      tip: tips[0]
    };
  }
}

window.MultiplayerMarketEngine = MultiplayerMarketEngine;
