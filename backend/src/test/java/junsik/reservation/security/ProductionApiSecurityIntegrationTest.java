package junsik.reservation.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.verifyNoInteractions;

import java.net.URI;
import java.net.URLDecoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;
import org.redisson.api.RedissonClient;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.oauth2.client.authentication.OAuth2AuthenticationToken;
import org.springframework.security.oauth2.core.OAuth2AuthenticationException;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import junsik.reservation.entity.member.Member;
import junsik.reservation.entity.member.SocialAccount;
import junsik.reservation.enums.MemberRole;
import junsik.reservation.enums.OAuthProvider;
import junsik.reservation.repository.MemberRepository;
import junsik.reservation.repository.OAuth2LoginCodeStore;
import junsik.reservation.repository.RefreshTokenStore;
import junsik.reservation.repository.SocialAccountRepository;
import junsik.reservation.service.auth.OAuth2MemberService;

// Real Tomcat and production security policy, with isolated H2 and no real provider or service connections.
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
		"server.address=127.0.0.1",
		"server.forward-headers-strategy=none",
		"server.servlet.session.tracking-modes=cookie",
		"server.servlet.session.cookie.name=__Host-reservation-oauth",
		"server.servlet.session.cookie.path=/",
		"server.servlet.session.cookie.secure=true",
		"server.servlet.session.cookie.http-only=true",
		"server.servlet.session.cookie.same-site=lax",
		"spring.datasource.url=jdbc:h2:mem:production_security;MODE=MySQL;DB_CLOSE_DELAY=-1;DB_CLOSE_ON_EXIT=FALSE",
		"reservation.security.production-boundary=true",
		"reservation.oauth2.frontend-base-url=https://booking.fixture.internal:443/",
		"spring.security.oauth2.client.registration.google.redirect-uri=https://api.fixture.internal/login/oauth2/code/google",
		"springdoc.api-docs.enabled=false", "springdoc.swagger-ui.enabled=false"
})
class ProductionApiSecurityIntegrationTest {

	private static final String FRONTEND = "https://booking.fixture.internal";
	private static final String START = "/api/v1/auth/oauth2/google/start?state=fixture-state-0123456789-abcdefghijkl";
	private static final String AUTHORIZE = "/oauth2/authorization/google";

	private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();
	@LocalServerPort int port;
	@Autowired JwtTokenProvider tokens;
	@Autowired OAuth2MemberService google;
	@Autowired OAuth2AuthenticationSuccessHandler successHandler;
	@Autowired MemberRepository members;
	@Autowired SocialAccountRepository accounts;
	@Autowired JdbcTemplate jdbc;
	@MockitoBean RedissonClient redisson;
	@MockitoBean RefreshTokenStore refreshStore;
	@MockitoBean OAuth2LoginCodeStore codeStore;

	@Test
	void onlyFrontendOriginCanPreflightAndCookiesAreNotGranted() throws Exception {
		String album = "/api/v1/rooms/9000/media";
		var allowed = send("OPTIONS", album, "Origin", FRONTEND, "Access-Control-Request-Method", "POST",
				"Access-Control-Request-Headers", "authorization,content-type,if-match");
		assertThat(allowed.statusCode()).isEqualTo(200);
		assertThat(header(allowed, "Access-Control-Allow-Origin")).isEqualTo(FRONTEND);
		assertThat(header(allowed, "Access-Control-Allow-Headers")).containsIgnoringCase("if-match");
		assertThat(allowed.headers().firstValue("Access-Control-Allow-Credentials")).isEmpty();
		for (String origin : List.of("null", "http://booking.fixture.internal", FRONTEND + ".other",
				"https://booking.fixture.internal:9443")) {
			var denied = send("OPTIONS", album, "Origin", origin, "Access-Control-Request-Method", "POST");
			assertThat(denied.statusCode()).isEqualTo(403);
			assertThat(denied.headers().firstValue("Access-Control-Allow-Origin")).isEmpty();
		}
		assertThat(send("OPTIONS", album, "Origin", FRONTEND, "Access-Control-Request-Method", "TRACE").statusCode())
				.isEqualTo(403);
		assertThat(send("OPTIONS", "/actuator/prometheus", "Origin", FRONTEND,
				"Access-Control-Request-Method", "GET").headers().firstValue("Access-Control-Allow-Origin")).isEmpty();
		var actual = send("GET", "/api/v1/accommodations", "Origin", FRONTEND);
		assertThat(actual.statusCode()).isEqualTo(200);
		assertThat(header(actual, "Access-Control-Expose-Headers")).contains("ETag", "X-Correlation-ID");
		assertThat(send("GET", "/api/v1/accommodations", "Origin", FRONTEND + ".other").statusCode()).isEqualTo(403);
	}

	@Test
	void blocksApiDocsAndManagementEvenForAdminAndKeepsBrowserSecurityHeaders() throws Exception {
		for (String path : List.of("/v3/api-docs", "/v3/api-docs.yaml", "/v3/api-docs/swagger-config",
				"/swagger-ui.html", "/swagger-ui/index.html")) {
			assertThat(send("GET", path).statusCode()).isEqualTo(401);
			assertThat(send("GET", path, "Authorization", bearer(MemberRole.ADMIN)).statusCode()).isEqualTo(403);
		}
		assertThat(send("GET", "/actuator/health", "Authorization", bearer(MemberRole.ADMIN)).statusCode())
				.isBetween(400, 499);
		var response = send("GET", "/api/v1/accommodations");
		assertThat(header(response, "X-Content-Type-Options")).isEqualToIgnoringCase("nosniff");
		assertThat(header(response, "X-Frame-Options")).isEqualToIgnoringCase("deny");
		assertThat(header(response, "Referrer-Policy")).isEqualToIgnoringCase("no-referrer");
		assertThat(send("GET", "/api/v1/rooms/9000/media", "Authorization", bearer(MemberRole.USER)).statusCode())
				.isEqualTo(403);
	}

	@Test
	void providerRedirectIsPinnedAndOAuthCookieDoesNotAuthorizeTheApi() throws Exception {
		assertThat(send("GET", AUTHORIZE).statusCode()).isEqualTo(401);
		var started = send("GET", START);
		assertThat(started.statusCode()).isEqualTo(302);
		assertThat(header(started, "Location")).isEqualTo(AUTHORIZE);
		assertThat(header(started, "Cache-Control")).contains("no-store");
		String cookie = header(started, "Set-Cookie");
		assertThat(cookie).startsWith("__Host-reservation-oauth=").contains("Path=/", "Secure", "HttpOnly", "SameSite=Lax")
				.doesNotContain("Domain=", "domain=");
		String session = cookie.split(";", 2)[0]; // Explicitly simulate the cookie on an edge-to-app HTTP hop.
		var redirect = send("GET", AUTHORIZE, "Cookie", session, "Forwarded", "proto=http;host=other.fixture.internal",
				"X-Forwarded-Host", "other.fixture.internal", "X-Forwarded-Proto", "http");
		assertThat(redirect.statusCode()).isEqualTo(302);
		var destination = URI.create(header(redirect, "Location"));
		assertThat(destination.getScheme()).isEqualTo("https");
		assertThat(destination.getHost()).isEqualTo("accounts.google.com");
		var query = org.springframework.web.util.UriComponentsBuilder.fromUri(destination).build().getQueryParams();
		assertThat(URLDecoder.decode(query.getFirst("redirect_uri"), StandardCharsets.UTF_8))
				.isEqualTo("https://api.fixture.internal/login/oauth2/code/google");
		assertThat(query.containsKey("state")).isTrue();
		assertThat(query.getFirst("code_challenge_method")).isEqualTo("S256");
		assertThat(send("GET", "/api/v1/reservations", "Cookie", session).statusCode()).isEqualTo(401);
		assertThat(send("POST", "/api/v1/auth/logout", "Cookie", session).statusCode()).isEqualTo(401);
		var failed = send("GET", "/login/oauth2/code/google?error=access_denied&state=invalid-fixture-state",
				"Cookie", session);
		assertThat(failed.statusCode()).isEqualTo(302);
		assertThat(header(failed, "Location")).startsWith(FRONTEND + "/oauth2/callback#error=");
		assertThat(send("GET", AUTHORIZE, "Cookie", session).statusCode()).isEqualTo(401);
	}

	@Test
	void productionNeverReturnsTokensOnCallbackWithoutFrontendState() throws Exception {
		var claims = claims("no-state-sub", "no-state@gmail.com");
		var user = OAuth2MemberPrincipal.of(Member.createUser("no-state@gmail.com", "unused-fixture"),
				"no-state-sub", claims);
		var response = new MockHttpServletResponse();
		successHandler.onAuthenticationSuccess(new MockHttpServletRequest(), response,
				new OAuth2AuthenticationToken(user, user.getAuthorities(), "google"));
		assertThat(response.getStatus()).isEqualTo(401);
		assertThat(response.getContentAsString()).doesNotContain("accessToken", "refreshToken");
		assertThat(response.getHeader("Cache-Control")).contains("no-store");
		verifyNoInteractions(refreshStore, codeStore);
	}

	@Test
	void bindsReturningUserBySubjectButDoesNotAutomaticallyLinkByEmailOrGrantAdmin() {
		var provisioned = google.provisionMember(OAuthProvider.GOOGLE, claims("first-sub", "first@gmail.com"));
		assertThat(google.provisionMember(OAuthProvider.GOOGLE, claims("first-sub", "new@gmail.com")).getMemberId())
				.isEqualTo(provisioned.getMemberId());
		assertThatThrownBy(() -> google.provisionMember(OAuthProvider.GOOGLE, claims("another-sub", "first@gmail.com")))
				.isInstanceOf(OAuth2AuthenticationException.class);
		members.saveAndFlush(Member.createUser("password@gmail.com", "unused-fixture"));
		assertThatThrownBy(() -> google.provisionMember(OAuthProvider.GOOGLE, claims("new-sub", "password@gmail.com")))
				.isInstanceOf(OAuth2AuthenticationException.class);
		assertThat(accounts.findByProviderAndProviderUserId(OAuthProvider.GOOGLE, "new-sub")).isEmpty();
		assertThatThrownBy(() -> google.provisionMember(OAuthProvider.GOOGLE, claims("external-sub", "external@fixture.internal")))
				.isInstanceOf(OAuth2AuthenticationException.class);
		var admin = members.saveAndFlush(Member.createUser("admin@gmail.com", "unused-fixture"));
		accounts.saveAndFlush(SocialAccount.create(admin, OAuthProvider.GOOGLE, "old-admin-sub"));
		jdbc.update("UPDATE members SET role = 'ADMIN' WHERE id = ?", admin.getId());
		assertThatThrownBy(() -> google.provisionMember(OAuthProvider.GOOGLE, claims("old-admin-sub", "admin@gmail.com")))
				.isInstanceOf(OAuth2AuthenticationException.class);
	}

	private static Map<String, Object> claims(String subject, String email) {
		return Map.of("sub", subject, "email", email, "email_verified", true);
	}

	private String bearer(MemberRole role) {
		return "Bearer " + tokens.createAccessToken(9000L, role);
	}

	private HttpResponse<String> send(String method, String path, String... headers) throws Exception {
		var request = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path))
				.timeout(Duration.ofSeconds(5)).method(method, HttpRequest.BodyPublishers.noBody());
		if (headers.length != 0) request.headers(headers);
		return client.send(request.build(), HttpResponse.BodyHandlers.ofString());
	}

	private static String header(HttpResponse<?> response, String name) {
		return response.headers().firstValue(name).orElseThrow();
	}
}
