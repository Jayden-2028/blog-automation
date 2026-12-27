export type CategorySlug = "tax-refund" | "benefits" | "fixed-costs";

export const SITE = {
  name: "실속계산서",
  englishName: "SilSok Note",
  tagline: "세금·환급·지원금·고정비를 계산기와 기준표로 깔끔하게 정리하는 생활 금융 가이드",
  description:
    "연말정산·실업급여·퇴직금·전기요금·알뜰폰 등 놓치기 쉬운 돈과 제도를 정확한 공식 계산기와 2026년 최신 기준표로 확인하세요.",
  defaultUrl: "https://silsok-note.pages.dev",
  author: "실속계산서 편집팀",
  email: "contact@silsok-note.pages.dev",
} as const;

export const CATEGORIES: ReadonlyArray<{
  slug: CategorySlug;
  name: string;
  accent: string;
  bgSoft: string;
  description: string;
}> = [
  {
    slug: "tax-refund",
    name: "세금·환급",
    accent: "#059669",
    bgSoft: "#ECFDF5",
    description: "연말정산, 종합소득세, 카드 공제, 국세·지방세 환급 실전 계산 가이드",
  },
  {
    slug: "benefits",
    name: "지원금·제도",
    accent: "#0284C7",
    bgSoft: "#EFF6FF",
    description: "실업급여, 퇴직금, 정부 지원금, K-패스, 개정 생활 제도 총정리",
  },
  {
    slug: "fixed-costs",
    name: "고정비·비교",
    accent: "#D97706",
    bgSoft: "#FFFBEB",
    description: "알뜰폰, OTT·AI 구독, 전기·가스 누진세, 통신·카드 고정비 절감 비교",
  },
];

export const CALCULATORS = [
  {
    slug: "unemployment",
    title: "실업급여 모의 계산기",
    shortTitle: "실업급여",
    category: "benefits" as CategorySlug,
    summary: "연령·고용보험 가입기간·최근 3개월 평균 월급으로 1일 구직급여액과 총 예상 수령액을 계산합니다.",
  },
  {
    slug: "severance",
    title: "퇴직금 계산기",
    shortTitle: "퇴직금",
    category: "benefits" as CategorySlug,
    summary: "재직일수, 최근 3개월 급여, 상여금, 연차수당을 반영해 평균임금과 예상 퇴직금을 산출합니다.",
  },
  {
    slug: "electricity",
    title: "주택용 전기요금 누진세 계산기",
    shortTitle: "전기요금",
    category: "fixed-costs" as CategorySlug,
    summary: "월 사용량(kWh)과 계절(하계/기타)을 선택해 누진 구간별 요금과 총 납부 예상액을 확인합니다.",
  },
  {
    slug: "telecom",
    title: "알뜰폰 vs 통신3사 절감 계산기",
    shortTitle: "통신비 절감",
    category: "fixed-costs" as CategorySlug,
    summary: "현재 통신비·결합할인 대비 알뜰폰 전환 시 월/연/2년 누적 순절감액을 비교합니다.",
  },
  {
    slug: "year-end-tax",
    title: "연말정산 카드 소득공제 계산기",
    shortTitle: "카드 소득공제",
    category: "tax-refund" as CategorySlug,
    summary: "총급여와 신용·체크·전통시장·대중교통 사용액으로 25% 초과 공제액과 예상 절세액을 계산합니다.",
  },
] as const;

export function getCategoryMeta(slug: CategorySlug) {
  return CATEGORIES.find((c) => c.slug === slug) ?? CATEGORIES[0];
}
