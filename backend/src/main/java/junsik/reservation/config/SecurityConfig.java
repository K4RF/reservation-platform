package junsik.reservation.config;

import java.util.List;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpMethod;
import org.springframework.security.authentication.AuthenticationManager;
import org.springframework.security.authentication.ProviderManager;
import org.springframework.security.authentication.dao.DaoAuthenticationProvider;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.oauth2.client.registration.ClientRegistrationRepository;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.security.web.header.writers.ReferrerPolicyHeaderWriter.ReferrerPolicy;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;

import junsik.reservation.security.JwtAccessDeniedHandler;
import junsik.reservation.security.JwtAuthenticationEntryPoint;
import junsik.reservation.security.JwtAuthenticationFilter;
import junsik.reservation.security.OAuth2AuthenticationFailureHandler;
import junsik.reservation.security.OAuth2AuthenticationSuccessHandler;
import junsik.reservation.security.OAuth2FrontendFlow;
import junsik.reservation.service.auth.OAuth2MemberService;

@Configuration
public class SecurityConfig {

	@Bean
	AuthenticationManager authenticationManager(
			UserDetailsService userDetailsService,
			PasswordEncoder passwordEncoder
	) {
		DaoAuthenticationProvider provider = new DaoAuthenticationProvider(userDetailsService);
		provider.setPasswordEncoder(passwordEncoder);
		return new ProviderManager(provider);
	}

	@Bean
	SecurityFilterChain securityFilterChain(
			HttpSecurity http,
			JwtAuthenticationFilter jwtAuthenticationFilter,
			JwtAuthenticationEntryPoint authenticationEntryPoint,
			JwtAccessDeniedHandler accessDeniedHandler,
			OAuth2MemberService oauth2MemberService,
			OAuth2AuthenticationSuccessHandler oauth2SuccessHandler,
			OAuth2AuthenticationFailureHandler oauth2FailureHandler,
			OAuth2FrontendFlow frontendFlow,
			ClientRegistrationRepository clients,
			@Value("${reservation.security.production-boundary:false}") boolean production
	) throws Exception {
		if (production) {
			http.cors(cors -> cors.configurationSource(productionCors(frontendFlow.origin())));
		}
		// Business API authorization uses explicit Bearer headers/JSON credentials, never the OAuth session.
		http
				.csrf(AbstractHttpConfigurer::disable)
				.formLogin(AbstractHttpConfigurer::disable)
				.httpBasic(AbstractHttpConfigurer::disable)
				.logout(AbstractHttpConfigurer::disable)
				.headers(headers -> headers.referrerPolicy(policy -> policy.policy(ReferrerPolicy.NO_REFERRER)))
				.sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
				.exceptionHandling(exceptions -> exceptions
						.authenticationEntryPoint(authenticationEntryPoint)
						.accessDeniedHandler(accessDeniedHandler))
				.oauth2Login(oauth2 -> {
					if (production) oauth2.loginPage("/api/v1/auth/oauth2/google/start");
					oauth2.authorizationEndpoint(authorization -> authorization
								.authorizationRequestResolver(frontendFlow.authorizationResolver(clients)))
						.userInfoEndpoint(userInfo -> userInfo.userService(oauth2MemberService))
						.successHandler(oauth2SuccessHandler)
						.failureHandler(oauth2FailureHandler);
				})
				.authorizeHttpRequests(authorize -> {
					var apiDocs = authorize.requestMatchers("/v3/api-docs", "/v3/api-docs/**",
							"/v3/api-docs.yaml", "/swagger-ui/**", "/swagger-ui.html");
					if (production) apiDocs.denyAll(); else apiDocs.permitAll();
					// The OAuth filter has already redirected valid, session-bound initiation.
					var providerStart = authorize.requestMatchers(HttpMethod.GET, "/oauth2/authorization/google");
					if (production) providerStart.denyAll(); else providerStart.permitAll();
					authorize
						.requestMatchers(HttpMethod.POST, "/api/v1/members").permitAll()
						.requestMatchers(HttpMethod.POST, "/api/v1/auth/login").permitAll()
						.requestMatchers(HttpMethod.POST, "/api/v1/auth/reissue").permitAll()
						.requestMatchers(HttpMethod.GET, "/api/v1/auth/oauth2/google/start").permitAll()
						.requestMatchers(HttpMethod.POST, "/api/v1/auth/oauth2/exchange").permitAll()
						.requestMatchers("/api/v1/accommodations/*/media", "/api/v1/accommodations/*/media/**",
								"/api/v1/rooms/*/media", "/api/v1/rooms/*/media/**").hasRole("ADMIN")
						.requestMatchers(HttpMethod.GET,
								"/api/v1/media/*/content",
								"/api/v1/accommodations", "/api/v1/accommodations/*",
								"/api/v1/accommodations/locations/suggestions",
								"/api/v1/accommodations/*/booking-policy",
								"/api/v1/accommodations/*/rooms", "/api/v1/accommodations/*/rooms/available",
								"/api/v1/rooms/*", "/api/v1/rooms/*/prices/*").permitAll()
						.requestMatchers(HttpMethod.POST, "/api/v1/accommodations").hasRole("ADMIN")
						.requestMatchers(HttpMethod.POST, "/api/v1/accommodations/*/rooms").hasRole("ADMIN")
						.requestMatchers(HttpMethod.POST, "/api/v1/accommodations/*/booking-policy")
						.hasRole("ADMIN")
						.requestMatchers(HttpMethod.POST, "/api/v1/accommodations/*/cancellation-policy")
						.hasRole("ADMIN")
						.requestMatchers(HttpMethod.POST, "/api/v1/rooms/*/prices").hasRole("ADMIN")
						.requestMatchers(HttpMethod.POST, "/api/v1/rooms/*/inventories").hasRole("ADMIN")
						.requestMatchers(HttpMethod.PUT, "/api/v1/accommodations/*", "/api/v1/rooms/*")
						.hasRole("ADMIN")
						.requestMatchers(HttpMethod.PUT, "/api/v1/accommodations/*/booking-policy")
						.hasRole("ADMIN")
						.requestMatchers(HttpMethod.PUT, "/api/v1/accommodations/*/cancellation-policy")
						.hasRole("ADMIN")
						.requestMatchers(HttpMethod.PUT, "/api/v1/rooms/*/prices/*").hasRole("ADMIN")
						.requestMatchers(HttpMethod.PUT, "/api/v1/rooms/*/inventories/*").hasRole("ADMIN")
						.requestMatchers(HttpMethod.GET, "/api/v1/rooms/*/inventories").hasRole("ADMIN")
						.requestMatchers(
								HttpMethod.PATCH,
								"/api/v1/accommodations/*/status",
								"/api/v1/rooms/*/status"
						).hasRole("ADMIN")
						.requestMatchers(HttpMethod.GET, "/login/oauth2/code/google").permitAll()
						.requestMatchers("/error").permitAll()
						.requestMatchers("/api/v1/admin/**").hasRole("ADMIN")
						.anyRequest().authenticated();
				})
				.addFilterBefore(jwtAuthenticationFilter, UsernamePasswordAuthenticationFilter.class);

		return http.build();
	}

	private static UrlBasedCorsConfigurationSource productionCors(String origin) {
		var config = new CorsConfiguration();
		config.setAllowedOrigins(List.of(origin));
		config.setAllowedMethods(List.of("GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"));
		config.setAllowedHeaders(List.of("Authorization", "Content-Type", "If-Match", "Idempotency-Key", "X-Correlation-ID"));
		config.setExposedHeaders(List.of("ETag", "Location", "X-Correlation-ID"));
		config.setAllowCredentials(false);
		config.setMaxAge(300L);
		var source = new UrlBasedCorsConfigurationSource();
		source.registerCorsConfiguration("/api/v1/**", config);
		return source;
	}
}
