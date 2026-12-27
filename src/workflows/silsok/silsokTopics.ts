/**
 * 실속계산서 (SilSok Note) 공용 시드 키워드·카테고리·추론 유틸.
 * silsokPipelineCli.ts(제안·초안)와 silsokTelegramHandler.ts(버튼 콜백·명령)가 함께 참조한다.
 */

export type SilSokCategory = "tax-refund" | "benefits" | "fixed-costs";

export type SeedTopic = {
  keyword: string;
  category: SilSokCategory;
  slug: string;
  calculatorSlug?: string;
  angle: string;
};

export const CATEGORY_LABELS: Record<SilSokCategory, string> = {
  "tax-refund": "세금·환급",
  benefits: "지원금·제도",
  "fixed-costs": "고정비·비교",
};

/**
 * 모든 slug는 텔레그램 callback_data 제한(UTF-8 64바이트)을 넘기지 않도록
 * `ss:skip:<slug>`(접두사 8바이트) 기준 56바이트 이하로 유지한다.
 */
export const SEED_POOL: SeedTopic[] = [
  // 세금·환급
  {
    keyword: "연말정산 월세 세액공제 조건 한도 서류",
    category: "tax-refund",
    slug: "year-end-tax-rent-deduction",
    angle: "총급여 기준 공제율·한도와 확정일자 없이도 신청 가능한 조건 정리",
  },
  {
    keyword: "종합소득세 5월 신고 프리랜서 3.3% 환급",
    category: "tax-refund",
    slug: "freelancer-tax-refund-guide",
    angle: "단순경비율 vs 기준경비율, 홈택스 모두채움 환급 절차",
  },
  {
    keyword: "국세 지방세 환급금 숨은 돈 조회 신청",
    category: "tax-refund",
    slug: "unclaimed-tax-refund-lookup",
    angle: "홈택스·위택스·정부24 3분 조회와 환급 계좌 등록 체크리스트",
  },
  {
    keyword: "연금저축 IRP 세액공제 한도 900만원 전략",
    category: "tax-refund",
    slug: "irp-pension-savings-tax-credit",
    angle: "총급여 5,500만원 기준 공제율 차이와 중도해지 주의점",
  },
  {
    keyword: "의료비 세액공제 실손보험 차감 계산법",
    category: "tax-refund",
    slug: "medical-expense-tax-deduction",
    angle: "총급여 3% 문턱 계산과 안경·산후조리원·치과 공제 체크",
  },
  {
    keyword: "근로장려금 반기 신청 조건 지급일 계산",
    category: "tax-refund",
    slug: "eitc-eligibility-payment-guide",
    angle: "단독·홑벌이·맞벌이 소득·재산 요건과 정기 vs 반기 차이",
  },
  // 지원금·제도
  {
    keyword: "퇴직금 계산 기준 평균임금 통상임금 차이",
    category: "benefits",
    slug: "severance-pay-calculation-guide",
    calculatorSlug: "severance",
    angle: "상여금·연차수당 반영 공식과 1년 미만·주15시간 주의사항",
  },
  {
    keyword: "K-패스 기후동행카드 교통비 비교 손익분기점",
    category: "benefits",
    slug: "kpass-vs-climate-card-breakeven",
    angle: "월 이용 횟수·청년·경기/인천 거주자별 유리한 카드 계산",
  },
  {
    keyword: "건강보험 피부양자 탈락 조건 지역가입자 보험료",
    category: "benefits",
    slug: "nhis-dependent-eligibility-guide",
    angle: "소득 2,000만원·재산 5.4억 기준과 임의계속가입 활용법",
  },
  {
    keyword: "국민연금 조기수령 vs 연기연금 손익분기 나이",
    category: "benefits",
    slug: "national-pension-early-vs-delayed",
    angle: "연 6% 감액 vs 7.2% 증액 기준 손익분기 나이 시뮬레이션",
  },
  {
    keyword: "청년도약계좌 중도해지 조건 정부기여금 유지",
    category: "benefits",
    slug: "youth-leap-account-guide",
    angle: "3년 이상 유지 시 비과세·기여금 혜택과 갈아타기 체크",
  },
  {
    keyword: "실업급여 자진퇴사 인정 사유 증빙 서류",
    category: "benefits",
    slug: "unemployment-voluntary-resignation",
    calculatorSlug: "unemployment",
    angle: "임금체불·통근 왕복 3시간·권고사직 증빙 체크리스트",
  },
  // 고정비·비교
  {
    keyword: "주택용 전기요금 누진세 구간 절약 방법",
    category: "fixed-costs",
    slug: "residential-electricity-progressive-rate",
    calculatorSlug: "electricity",
    angle: "하계 vs 기타 계절 누진 구간과 에어컨·제습기 월 요금 체감 계산",
  },
  {
    keyword: "OTT 구독료 할인 가족공유 요금제 비교",
    category: "fixed-costs",
    slug: "ott-subscription-cost-comparison",
    angle: "넷플릭스·디즈니+·유튜브 프리미엄 결합·통신사 할인 비교",
  },
  {
    keyword: "자동차보험 다이렉트 특약 할인 마일리지 정리",
    category: "fixed-costs",
    slug: "direct-car-insurance-discount-tips",
    angle: "주행거리·블랙박스·티맵 안전운전·자녀할인 중복 체크",
  },
  {
    keyword: "신용카드 연회비 대비 고정비 할인 카드 고르는 법",
    category: "fixed-costs",
    slug: "fixed-cost-discount-card-guide",
    angle: "공과금·통신비·관리비 실적 인정 여부와 피킹률 계산법",
  },
  {
    keyword: "생성형 AI 유료 구독료 비교 챗GPT 클로드 제미나이",
    category: "fixed-costs",
    slug: "ai-subscription-plan-comparison",
    angle: "월 $20 요금제별 한도·강점과 가족·직장 중복 지출 줄이는 기준",
  },
  {
    keyword: "전월세 대출 이자 절감 갈아타기 체크리스트",
    category: "fixed-costs",
    slug: "jeonse-loan-refinance-checklist",
    angle: "중도상환수수료 손익분기점과 우대금리 항목 점검",
  },
];

export function findSeedBySlug(slug: string): SeedTopic | undefined {
  return SEED_POOL.find((s) => s.slug === slug);
}

export function inferCategoryFromKeyword(keyword: string): SilSokCategory {
  const k = keyword.toLowerCase();
  if (
    /연말정산|소득공제|세액공제|종소세|종합소득세|환급|양도세|증여세|상속세|부가세|취득세|재산세|원천징수|장려금|irp|연금저축|세금|3\.3%/.test(
      k
    )
  ) {
    return "tax-refund";
  }
  if (
    /실업급여|퇴직금|지원금|청년도약|청년월세|건강보험|피부양자|국민연금|기초연금|육아휴직|출산|바우처|보조금|k-패스|기후동행|제도|수당/.test(
      k
    )
  ) {
    return "benefits";
  }
  if (
    /알뜰폰|통신|요금|전기|가스|누진|구독|ott|보험|연회비|할인|대출|이자|고정비|관리비|적금|카드 비교|ai/.test(k)
  ) {
    return "fixed-costs";
  }
  return "benefits";
}

export function inferCalculatorSlug(category: SilSokCategory, keyword: string): string | undefined {
  if (keyword.includes("실업급여")) return "unemployment";
  if (keyword.includes("퇴직금")) return "severance";
  if (keyword.includes("전기요금") || keyword.includes("누진세")) return "electricity";
  if (keyword.includes("알뜰폰") || keyword.includes("통신")) return "telecom";
  if (keyword.includes("카드") && keyword.includes("소득공제")) return "year-end-tax";
  if (category === "tax-refund") return "year-end-tax";
  if (category === "fixed-costs" && keyword.includes("요금")) return "electricity";
  return undefined;
}
