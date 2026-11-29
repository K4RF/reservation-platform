package junsik.reservation.support;

import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;

import junsik.reservation.global.observability.OperationalMeters;

@TestConfiguration(proxyBeanMethods = false)
public class OperationalMeterTestConfiguration {

	@Bean(destroyMethod = "close")
	SimpleMeterRegistry operationalRegistry() {
		return new SimpleMeterRegistry();
	}

	@Bean
	@Primary
	OperationalMeters observedOperations(SimpleMeterRegistry operationalRegistry) {
		return new OperationalMeters(operationalRegistry);
	}

	public static double count(MeterRegistry registry, String name, String... tags) {
		var search = registry.find(name).tags(tags);
		var counter = search.counter();
		if (counter != null) return counter.count();
		var timer = search.timer();
		return timer == null ? 0 : timer.count();
	}
}
