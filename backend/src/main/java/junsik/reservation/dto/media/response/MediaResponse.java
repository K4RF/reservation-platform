package junsik.reservation.dto.media.response;

import io.swagger.v3.oas.annotations.media.Schema;
import junsik.reservation.entity.media.CatalogMedia;
import junsik.reservation.entity.media.ImportedMediaRights;

@Schema(description = "공개 이미지 메타데이터. URL은 API origin 기준 상대 경로이며 저장된 이미지 파일을 제공한다(업로드 시 재인코딩). width/height로 비율을 계산한다.")
public record MediaResponse(
		Long mediaId,
		@Schema(example = "/api/v1/media/1/content") String url,
		String altText,
		int width,
		int height,
		long byteSize,
		String contentType,
		int sortOrder,
		@Schema(description = "검토된 외부 사진의 공개 크레딧. 승인 자료 및 내부 식별자는 포함하지 않는다.") Attribution attribution
) {
	public record Attribution(String title, String author, ImportedMediaRights.License license, String sourceUrl) { }

	public static MediaResponse from(CatalogMedia media) {
		var rights = ImportedMediaRights.read(media.getSource(), media.getRightsRecord());
		return new MediaResponse(media.getId(), "/api/v1/media/" + media.getId() + "/content",
				media.getAltText(), media.getWidth(), media.getHeight(), media.getByteSize(),
				media.getFormat().getContentType(), media.getSortOrder(), rights == null ? null :
						new Attribution(rights.title(), rights.author(), rights.license(), media.getSource()));
	}
}
