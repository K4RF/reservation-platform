package junsik.reservation.config;

import org.redisson.Redisson;
import org.redisson.api.RedissonClient;
import org.redisson.config.Config;
import org.redisson.config.SslVerificationMode;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
@EnableConfigurationProperties(ReservationLockProperties.class)
public class RedissonConfig {

	@Bean(destroyMethod = "shutdown")
	RedissonClient redissonClient(
			@Value("${spring.data.redis.host}") String host,
			@Value("${spring.data.redis.port}") int port,
			@Value("${spring.data.redis.ssl.enabled:false}") boolean tls,
			@Value("${spring.data.redis.username:}") String username,
			@Value("${spring.data.redis.password:}") String password
	) {
		return Redisson.create(clientConfig(host, port, tls, username, password));
	}

	static Config clientConfig(String host, int port, boolean tls, String username, String password) {
		Config config = new Config();
		if (tls) config.setSslVerificationMode(SslVerificationMode.STRICT);
		var server = config.useSingleServer().setAddress((tls ? "rediss://" : "redis://") + host + ":" + port);
		if (!username.isEmpty()) server.setUsername(username);
		if (!password.isEmpty()) server.setPassword(password);
		return config;
	}
}
