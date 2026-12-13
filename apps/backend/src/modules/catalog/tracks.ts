import type { ExamTypeInfoDto } from '../../contracts';

/** The tracks the product knows about, in display order. Which of them are *available* is decided by the catalog index. */
export const EXAM_TRACKS: ExamTypeInfoDto[] = [
  {
    id: 'TECH',
    label: 'Software Engineering & System Design',
    description: 'Distributed systems, consensus, caching, low-latency architectures.',
    icon: '💻',
    popularTopics: ['CAP Theorem', 'Cache Invalidation', 'Raft Consensus'],
  },
  {
    id: 'PM',
    label: 'Product Management & Strategy',
    description: 'CIRCLES framework, North Star metrics, A/B experiment design.',
    icon: '🎯',
    popularTopics: ['CIRCLES Framework', 'North Star Metric', 'GTM Strategy'],
  },
  {
    id: 'FINANCE',
    label: 'Quantitative Finance & Valuation',
    description: 'Discounted Cash Flow (DCF), LBO multiples, option pricing.',
    icon: '📈',
    popularTopics: ['DCF Valuation', 'WACC Mechanics', 'LBO Modeling'],
  },
  {
    id: 'UPSC',
    label: 'UPSC Civil Services',
    description: 'Polity & Constitution, Macroeconomics, Indian Modern History.',
    icon: '🏛️',
    popularTopics: ['Article 32 & Writs', 'Fiscal Deficit', '1857 Revolt'],
  },
  {
    id: 'IIT_JEE',
    label: 'IIT-JEE (Advanced)',
    description: 'Rotational dynamics, organic synthesis, calculus proofs.',
    icon: '⚛️',
    popularTopics: ['Moment of Inertia', 'SN1 vs SN2', 'Definite Integrals'],
  },
  {
    id: 'NEET',
    label: 'NEET Medical Entrance',
    description: 'Cardiac cycle, Mendelian genetics, chemical bonding.',
    icon: '🧬',
    popularTopics: ['Cardiac Cycle ECG', 'DNA Transcription', 'Glycolysis'],
  },
  {
    id: 'SCHOOL',
    label: 'CBSE Foundations (Class 6-10)',
    description: 'NCERT aligned high-yield video summaries and flashcards.',
    icon: '📚',
    popularTopics: ['Real Numbers', 'Light & Optics', 'Acids & Bases'],
  },
];
