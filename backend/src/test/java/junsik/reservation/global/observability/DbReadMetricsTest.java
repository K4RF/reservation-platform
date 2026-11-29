package junsik.reservation.global.observability;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowable;

import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.support.StaticListableBeanFactory;

class DbReadMetricsTest {

	@Test
	void onlyFixedOperationsAndOutcomesAreRecordedWithoutChangingTheResultOrException() {
		var registry = new SimpleMeterRegistry();
		try {
			var beans = new StaticListableBeanFactory();
			beans.addBean("registry", registry);
			var metrics = new DbReadMetrics(true, beans.getBeanProvider(MeterRegistry.class));
			Object result = new Object();
			var original = new IllegalStateException("private input stays out of meter labels");
			assertThat(metrics.measure(DbReadMetrics.Operation.STAY_AVAILABILITY, () -> result)).isSameAs(result);
			assertThat(catchThrowable(() -> metrics.measure(DbReadMetrics.Operation.CATALOG_SEARCH_DATED, () -> {
				throw original;
			}))).isSameAs(original);
			assertThat(registry.get(DbReadMetrics.NAME).tags("operation", "stay_availability", "outcome", "success")
					.timer().count()).isEqualTo(1);
			assertThat(registry.get(DbReadMetrics.NAME).tags("operation", "catalog_search_dated", "outcome", "failure")
					.timer().count()).isEqualTo(1);
			assertThat(registry.getMeters()).hasSize(6).allSatisfy(meter -> assertThat(meter.getId().getTags()).hasSize(2));
		} finally {
			registry.close();
		}
	}
}
