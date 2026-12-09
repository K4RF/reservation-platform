package junsik.reservation.support;

import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.security.MessageDigest;
import java.util.HexFormat;
import javax.imageio.ImageIO;
import org.springframework.mock.web.MockMultipartFile;
import junsik.reservation.dto.media.request.MediaMetadataRequest;
import junsik.reservation.entity.media.ImportedMediaRights;
import junsik.reservation.enums.MediaOwnerType;
import tools.jackson.databind.ObjectMapper;

public final class MediaUploadFixture {
	private MediaUploadFixture() { }

	public static byte[] png() { return image("png", 3, 2); }

	public static byte[] image(String format, int width, int height) {
		try {
			BufferedImage image = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
			try {
				image.setRGB(0, 0, 0x253b59);
				var output = new ByteArrayOutputStream();
				if (!ImageIO.write(image, format, output)) { throw new IllegalStateException("No fixture encoder"); }
				return output.toByteArray();
			} finally { image.flush(); }
		} catch (IOException exception) { throw new IllegalStateException(exception); }
	}

	public static MockMultipartFile file() { return new MockMultipartFile("file", "../../ignored.html", "text/html", png()); }

	public static MockMultipartFile metadata() {
		return new MockMultipartFile("metadata", "", "application/json", """
				{"altText":"격리된 테스트 픽셀", "source":"Generated BufferedImage fixture", "rightsRecord":"Test-only generated pixels, not property evidence"}
				""".getBytes(java.nio.charset.StandardCharsets.UTF_8));
	}

	public static MediaMetadataRequest attributed(MediaOwnerType type, long ownerId, byte[] bytes) throws Exception {
		String digest = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
		return new MediaMetadataRequest("합성 검증 이미지", "https://commons.wikimedia.org/wiki/File:Synthetic_397_fixture.png",
				ImportedMediaRights.PREFIX + new ObjectMapper().writeValueAsString(new ImportedMediaRights(
						"Synthetic fixture only", "Fixture author", ImportedMediaRights.License.CC_BY_4_0,
						"2026-12-10T00:00:00Z", "test-rights-397", "test-match-397",
						type, ownerId, digest, true, true, true, true, true)));
	}

	public static MockMultipartFile attributedPart(MediaMetadataRequest metadata) {
		return new MockMultipartFile("metadata", "", "application/json", new ObjectMapper().writeValueAsBytes(metadata));
	}
}
