package junsik.reservation.config;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.time.Clock;
import java.util.Properties;

import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import junsik.reservation.global.observability.MysqlStatusCollector;

@Configuration(proxyBeanMethods = false)
@ConditionalOnProperty(prefix = "reservation.observability", name = {"enabled", "mysql.enabled"}, havingValue = "true")
class MysqlMetricsConfig {

	@Bean(initMethod = "start", destroyMethod = "close")
	MysqlStatusCollector mysqlStatusCollector(MeterRegistry registry,
			@Value("${reservation.observability.mysql.password-file}") String passwordFile,
			@Value("${reservation.kafka.enabled:true}") boolean kafka,
			@Value("${reservation.kafka.outbox.enabled:true}") boolean outbox) {
		return new MysqlStatusCollector(() -> {
			if (passwordFile.isBlank()) throw new SQLException("Missing collector credential");
			String password;
			try {
				password = Files.readString(Path.of(passwordFile)).strip();
			} catch (IOException failure) {
				throw new SQLException("Collector credential unavailable");
			}
			if (!password.matches("[A-Za-z0-9_-]{43}")) throw new SQLException("Invalid collector credential");
			var props = new Properties();
			props.setProperty("user", "reservation-observer");
			props.setProperty("password", password);
			props.setProperty("sslMode", "REQUIRED");
			props.setProperty("connectTimeout", "1000");
			props.setProperty("socketTimeout", "1500");
			return DriverManager.getConnection("jdbc:mysql://mysql:3306/", props);
		}, Clock.systemUTC(), registry, kafka && outbox);
	}
}
