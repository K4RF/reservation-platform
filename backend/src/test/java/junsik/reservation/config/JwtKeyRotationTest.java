package junsik.reservation.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.util.Base64;

import org.junit.jupiter.api.Test;
import org.springframework.security.oauth2.jwt.JwtException;

import junsik.reservation.enums.MemberRole;
import junsik.reservation.security.JwtProperties;
import junsik.reservation.security.JwtTokenProvider;

class JwtKeyRotationTest {
	@Test
	void changingSingleKeyRejectsExistingAccessAndRefreshTokensAndAllowsNewLogin() {
		var previous = provider();
		var next = provider();
		String oldAccess = previous.createAccessToken(7L, MemberRole.USER);
		String oldRefresh = previous.createRefreshToken(7L, MemberRole.USER);
		assertThat(previous.getAuthentication(oldAccess).isAuthenticated()).isTrue();
		assertThat(previous.parseRefreshToken(oldRefresh).memberId()).isEqualTo(7L);
		assertThatThrownBy(() -> next.getAuthentication(oldAccess)).isInstanceOf(JwtException.class);
		assertThatThrownBy(() -> next.parseRefreshToken(oldRefresh)).isInstanceOf(JwtException.class);
		assertThat(next.getAuthentication(next.createAccessToken(7L, MemberRole.USER)).isAuthenticated()).isTrue();
		assertThat(next.parseRefreshToken(next.createRefreshToken(7L, MemberRole.USER)).memberId()).isEqualTo(7L);
	}

	private static JwtTokenProvider provider() {
		byte[] bytes = new byte[32];
		new SecureRandom().nextBytes(bytes);
		var properties = new JwtProperties(Base64.getEncoder().encodeToString(bytes), "rotation-fixture",
				Duration.ofMinutes(30), Duration.ofDays(14));
		var config = new JwtConfig();
		var key = config.jwtSecretKey(properties);
		return new JwtTokenProvider(config.jwtEncoder(key), config.jwtDecoder(key, properties),
				properties, Clock.systemUTC());
	}
}
