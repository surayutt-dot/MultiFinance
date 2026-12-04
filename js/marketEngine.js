/**
 * Competitive Multiplayer Market Engine
 * Calculates Cross-Elasticity Market Share, Supply & Demand Spillovers, and Financial Statements for All Teams.
 */

class MultiplayerMarketEngine {
  static processRound(roomState) {
    const monthNumber = roomState.currentMonth;
    const teams = roomState.teams || {};
    const teamIds = Object.keys(teams);

    if (teamIds.length === 0) return roomState;

    const decisions = (roomState.decisions && roomState.decisions[monthNumber]) ? roomState.decisions[monthNumber] : {};
    const marketEvent = window.MULTIPLAYER_CONFIG.marketEvents.find(e => e.month === monthNumber) || {
      title: "เดือนปกติ", description: "บรรยากาศการแข่งขันตามปกติ", demandMultiplier: 1.0, extraCost: 0
    };

    // 1. Calculate Individual Team Attractiveness Scores & Initial Demand
    let totalClassroomScore = 0;
    const teamScores = {};

    teamIds.forEach(tId => {
      const team = teams[tId];
      const dec = decisions[tId] || {
        price: 45,
        marketingBudget: 2000,
        staffCount: 1,
        newInventoryUnits: 800,
        debtRepayment: 0
      };

      const price = Math.min(200, Math.max(10, parseInt(dec.price) || 45));
      const mkt = Math.max(0, parseInt(dec.marketingBudget) || 0);
      const stf = Math.max(0, parseInt(dec.staffCount) || 0);
      const fixedAssetCost = team.fixedAssetsCost || 60000;

      let strategyAdvantage = 1.0;
      if (price <= 55) {
        strategyAdvantage = 1.18; // Mass Market volume bonus for affordable prices
      } else if (price > 80) {
        if (fixedAssetCost < 120000) {
          strategyAdvantage = Math.max(0.35, 1.0 - ((price - 80) / 120) * 0.65); // Basic setup price penalty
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

    // Total Potential Customer Demand in Classroom (1,800 cups baseline per team)
    const baseDemandPerTeam = 1800;
    const totalClassroomDemandPool = Math.round(baseDemandPerTeam * teamIds.length * marketEvent.demandMultiplier);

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
      const dec = decisions[tId] || {
        price: 45,
        marketingBudget: 2000,
        staffCount: 1,
        newInventoryUnits: 800,
        debtRepayment: 0
      };

      const price = Math.min(200, Math.max(10, parseInt(dec.price) || 45));
      const mkt = Math.max(0, parseInt(dec.marketingBudget) || 0);
      const stf = Math.max(0, parseInt(dec.staffCount) || 0);
      const newInventoryUnits = Math.max(0, parseInt(dec.newInventoryUnits) || 0);
      const debtRepayment = Math.max(0, parseInt(dec.debtRepayment) || 0);

      // Order new inventory (Allow Trade Credit so teams always have stock to sell & recover)
      const cogsUnit = window.MULTIPLAYER_CONFIG.cogsPerUnit;
      const requestedUnits = newInventoryUnits > 0 ? newInventoryUnits : 1000; // Default 1,000 cups
      const stockCost = requestedUnits * cogsUnit;

      team.inventoryUnits = Math.max(0, (team.inventoryUnits || 0) + requestedUnits);
      team.cash -= stockCost; // Allow trade credit flexibility
      team.inventoryValue = team.inventoryUnits * cogsUnit;

      // Max capacity constraint
      const maxCapacity = team.equipmentAsset ? team.equipmentAsset.capacity : 2000;
      const potentialDemand = Math.max(0, Math.min(teamDemands[tId] || 0, maxCapacity * 1.25));

      // Actual cups sold limited by available inventory stock
      const cupsSold = Math.max(0, Math.min(potentialDemand, team.inventoryUnits));
      const inventoryShortage = Math.max(0, potentialDemand - cupsSold);

      // Revenue & COGS (Guaranteed positive sales flow!)
      const revenue = Math.max(0, cupsSold * price);
      const cogs = Math.max(0, cupsSold * cogsUnit);
      const grossProfit = revenue - cogs;

      // Update Inventory after sales
      team.inventoryUnits = Math.max(0, team.inventoryUnits - cupsSold);
      team.inventoryValue = team.inventoryUnits * cogsUnit;

      // Operating Expenses
      const rent = window.MULTIPLAYER_CONFIG.baseRent;
      const staffSalary = stf * window.MULTIPLAYER_CONFIG.salaryPerStaff;
      const utilities = window.MULTIPLAYER_CONFIG.utilitiesBase + marketEvent.extraCost;
      const marketing = mkt;
      const totalOpEx = rent + staffSalary + utilities + marketing;

      // Depreciation
      const eqDep = team.equipmentAsset ? Math.round(team.equipmentAsset.price / team.equipmentAsset.depLifeMonths) : 1458;
      const renDep = team.renovationAsset ? Math.round(team.renovationAsset.price / team.renovationAsset.depLifeMonths) : 1041;
      const monthlyDepreciation = eqDep + renDep;

      // Interest Expense (1.5% monthly on bank debt)
      const bankLoan = team.debtAmount || 0;
      const interestExpense = Math.round(bankLoan * window.MULTIPLAYER_CONFIG.bankInterestRateMonthly);

      // Income Statement Summary
      const operatingProfit = grossProfit - totalOpEx;
      const profitBeforeTax = operatingProfit - monthlyDepreciation - interestExpense;
      const netProfit = profitBeforeTax; // Simplified 0 tax for 1st year clarity

      // Cash Flow Adjustments
      team.cash += revenue; // Cash in from sales
      team.cash -= totalOpEx; // Cash out for OPEX
      team.cash -= interestExpense; // Cash out for interest

      // Debt Principal Repayment
      let actualDebtRepayment = 0;
      if (debtRepayment > 0 && bankLoan > 0) {
        actualDebtRepayment = Math.min(debtRepayment, bankLoan, team.cash);
        team.cash -= actualDebtRepayment;
        team.debtAmount -= actualDebtRepayment;
      }

      // Balance Sheet & Retained Earnings Linkage (100% Balanced Accounting)
      if (!team.retainedEarnings) team.retainedEarnings = 0;
      team.retainedEarnings += netProfit;

      const displayCash = Math.max(0, team.cash);
      const overdraftDebt = team.cash < 0 ? Math.abs(team.cash) : 0; // Short-term bank overdraft liability

      const currentAssetsSubtotal = displayCash + team.inventoryValue;
      const fixedAssetsNet = Math.max(0, team.fixedAssetsCost - (monthlyDepreciation * monthNumber));
      const totalAssets = currentAssetsSubtotal + fixedAssetsNet;

      const bankLoanDebt = Math.max(0, team.debtAmount);
      const totalLiabilities = bankLoanDebt + overdraftDebt;
      const totalEquity = team.initialEquity + team.retainedEarnings;
      const totalLiabilitiesAndEquity = totalLiabilities + totalEquity;

      // Financial Ratios
      const roe = team.initialEquity > 0 ? ((totalEquity - team.initialEquity) / team.initialEquity) * 100 : 0;
      const deRatio = totalEquity > 0 ? (totalLiabilities / totalEquity) : 0;
      const currentRatio = totalLiabilities > 0 ? (currentAssetsSubtotal / totalLiabilities) : 99;

      const report = {
        month: monthNumber,
        teamId: tId,
        teamName: team.teamName,
        marketEvent,
        decisions: dec,
        demand: teamDemands[tId],
        cupsSold,
        inventoryShortage,
        marketShare: totalClassroomDemandPool > 0 ? ((teamDemands[tId] / totalClassroomDemandPool) * 100).toFixed(1) : 0,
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
          currentRatio: currentRatio.toFixed(2)
        }
      };

      roundReports[tId] = report;
    });

    // 4. Update Room State with Results & Leaderboard Rankings
    if (!roomState.reports) roomState.reports = {};
    roomState.reports[monthNumber] = roundReports;

    // Rank Teams by Net Worth (Total Equity)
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
}

window.MultiplayerMarketEngine = MultiplayerMarketEngine;
