package junsik.reservation.global.observability;

import static org.assertj.core.api.Assertions.*;

import java.util.Set;
import java.util.UUID;
import java.util.concurrent.*;

import jakarta.servlet.DispatcherType;
import jakarta.servlet.ServletException;

import org.junit.jupiter.api.Test;
import org.slf4j.MDC;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

class CorrelationFilterTest {
	private final CorrelationFilter filter = new CorrelationFilter();

	@Test void rejectsAmbiguousOrUnsafeHeadersAndRestoresTheCallingThreadEvenOnFailure() throws Exception {
		var valid = UUID.randomUUID().toString();
		for (var header : new String[][]{{}, {"not-an-id\r\nprivate"}, {"a".repeat(1000)}, {valid, valid}, {valid}}) {
			var req = new MockHttpServletRequest();
			var res = new MockHttpServletResponse();
			for (String value : header) req.addHeader(CorrelationFilter.HEADER, value);
			try (var prior = RequestLogs.scope("outer")) {
				assertThatThrownBy(() -> filter.doFilter(req, res, (q, s) -> {
					assertThat(RequestLogs.current()).isEqualTo(res.getHeader(CorrelationFilter.HEADER));
					throw new ServletException("synthetic");
				})).isInstanceOf(ServletException.class);
				String id = res.getHeader(CorrelationFilter.HEADER);
				assertThat(UUID.fromString(id).toString()).isEqualTo(id);
				assertThat(id.equals(valid)).isEqualTo(header.length == 1 && valid.equals(header[0]));
				for (var dispatch : Set.of(DispatcherType.ERROR, DispatcherType.ASYNC)) {
					req.setDispatcherType(dispatch);
					filter.doFilter(req, res, (q, s) -> assertThat(RequestLogs.current()).isEqualTo(id));
				}
				assertThat(RequestLogs.current()).isEqualTo("outer");
			}
		}
	}

	@Test void parallelAndReusedWorkersKeepIndependentScopes() throws Exception {
		var barrier = new CyclicBarrier(2);
		try (var pool = Executors.newFixedThreadPool(2)) {
			Callable<String> call = () -> {
				assertThat(MDC.get(RequestLogs.KEY)).isNull();
				var response = new MockHttpServletResponse();
				filter.doFilter(new MockHttpServletRequest(), response, (q, s) -> {
					try { barrier.await(2, TimeUnit.SECONDS); } catch (Exception e) { throw new ServletException(e); }
					assertThat(RequestLogs.current()).isEqualTo(response.getHeader(CorrelationFilter.HEADER));
				});
				assertThat(RequestLogs.current()).isNull();
				return response.getHeader(CorrelationFilter.HEADER);
			};
			for (int i = 0; i < 2; i++) {
				var first = pool.submit(call);
				var second = pool.submit(call);
				assertThat(first.get()).isNotEqualTo(second.get());
			}
		}
	}
}
