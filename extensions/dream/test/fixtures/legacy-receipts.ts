export const legacyReceipts = [
  {
    name: 'parked ask without script receipts',
    receipt: { automations: [], applied: 1 },
    next: {
      ask: {
        at: 2,
        automation: { id: 'A1', name: 'Dream reminder', pause: 3 },
        handoff: 'An anonymized parked handoff.',
        parked: 4,
      },
    },
  },
  {
    name: 'empty next with three script receipts',
    receipt: {
      automations: ['Schedule one', 'Schedule two', 'Schedule three'],
      applied: 1,
      scripts: ['A1', 'A2', 'A3'],
    },
    next: {},
  },
  {
    name: 'empty next with four script receipts',
    receipt: {
      automations: ['Schedule one'],
      applied: 1,
      scripts: ['A1', 'A2', 'A3', 'A4'],
    },
    next: {},
  },
]
