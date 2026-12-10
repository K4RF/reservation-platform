const messages = {
  browse:
    '숙소 정보는 카탈로그에서 제공됩니다. 숙소 제휴를 의미하지 않으며 실제 예약·결제는 발생하지 않습니다.',
  detail:
    '요금·객실 가용 여부·예약 정책은 데모용입니다. 날짜는 숙소 시간대 기준이며, 선택한 기간의 결과를 확인하세요.',
  booking:
    '실제 숙소에 예약이 접수되거나 결제가 발생하지 않습니다. 요금과 재고는 데모용이며, 투숙객 정보에는 테스트 값만 입력하세요.',
  result:
    '실제 숙소에 예약이 접수되거나 결제가 발생하지 않습니다. 서버에서 조회한 결과는 이 서비스에만 저장된 데모 기록입니다.',
  admin:
    '기본가·일별 요금·재고·예약 정책은 시뮬레이션에만 사용됩니다. 숙소가 판매하는 요금이나 재고와 연동되지 않습니다.',
} as const

export function CatalogDemoNotice({ context }: { context: keyof typeof messages }) {
  return (
    <p className="catalog-demo-notice">
      <strong>예약 데모</strong> · {messages[context]}
    </p>
  )
}
