package junsik.reservation;

import java.util.Arrays;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.builder.SpringApplicationBuilder;

@SpringBootApplication
public class BackendApplication {

	public static void main(String[] args) {
		if (Arrays.asList(args).contains("--check-production-config")) {
			checkProductionConfiguration(args);
			System.out.println("Production configuration validated (no service connections)");
			return;
		}
		SpringApplication.run(BackendApplication.class, args);
	}

	private static void checkProductionConfiguration(String[] args) {
		// No component scan or auto-configuration: use normal ConfigData and the same startup guard.
		try (var context = new SpringApplicationBuilder(ProductionCheckSource.class)
				.web(WebApplicationType.NONE).logStartupInfo(false).registerShutdownHook(false)
				.run(args)) {
			if (!context.getEnvironment().matchesProfiles("production")) {
				throw new IllegalStateException("Activate spring.profiles.active=production before configuration check");
			}
		}
	}

	static final class ProductionCheckSource {
	}
}
