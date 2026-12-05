export const SENTINEL_COLOR_TOKENS = {
  dark: {
    canvasVoid: '#09090B',
    navigationRail: '#0C0C0E',
    surfacePanel: '#121215',
    surfaceElevated: '#1A1A1F',
    surfaceInset: '#08080A',
    borderHairline: '#242429',
    borderStrong: '#36363E',
    textPrimary: '#FAFAFA',
    textSecondary: '#A1A1AA',
    textMuted: '#71717A',
    actionFill: '#FAFAFA',
    actionInk: '#09090B',
  },
  semantic: {
    critical: '#F87171',
    criticalBg: '#1F1012',
    criticalBorder: '#5C2227',
    warning: '#FBBF24',
    warningBg: '#1B160C',
    warningBorder: '#574118',
    nominal: '#4ADE80',
    nominalBg: '#0D1B12',
    nominalBorder: '#1E4A2D',
  },
} as const;

export const SENTINEL_BRAND_RULES = {
  markName: 'Enforcement Threshold Monolith',
  tagline: 'NO VALID AUTHORITY. NO EXECUTION.',
  clearSpaceRule: 'Maintain minimum clear space equal to 0.5x mark height on all four sides.',
  minimumSizesPx: {
    iconOnly: 16,
    inlineLockup: 20,
    navigationHeader: 24,
    documentHero: 32,
  },
  typography: {
    wordmarkFont: 'Plus Jakarta Sans',
    wordmarkWeight: 700,
    wordmarkTracking: '0.14em',
    interfaceFont: 'DM Sans',
    technicalFont: 'JetBrains Mono',
  },
  prohibitions: [
    'Never apply blue, cyan, purple, green, or decorative gradients to the SENTINEL mark.',
    'Never add glow effects, drop shadows, neon outlines, or shield embellishments.',
    'Never rotate, stretch, skew, or pair the mark with unaligned tagline badges inside app chrome.',
  ],
} as const;
