package junsik.reservation.global.observability;

import java.io.IOException;
import java.util.Set;
import java.util.UUID;

import jakarta.servlet.*;
import jakarta.servlet.http.*;

import org.slf4j.event.Level;
import org.springframework.web.servlet.HandlerMapping;

public final class CorrelationFilter implements Filter, ServletRequestListener {
	public static final String HEADER = "X-Correlation-ID";
	private static final String STATE = CorrelationFilter.class.getName();
	private static final String ROUTE = STATE + ".route";
	private static final Set<String> METHODS = Set.of("GET","POST","PUT","PATCH","DELETE","OPTIONS","HEAD");
	private record State(String id, long start, HttpServletResponse response) {}

	@Override public void doFilter(ServletRequest req, ServletResponse res, FilterChain chain) throws ServletException, IOException {
		var request = (HttpServletRequest) req;
		var response = (HttpServletResponse) res;
		State state = (State) request.getAttribute(STATE);
		if (state == null) {
			var values = request.getHeaders(HEADER);
			String candidate = values.hasMoreElements() ? values.nextElement() : null;
			String id = RequestLogs.valid(candidate) && !values.hasMoreElements() ? candidate : UUID.randomUUID().toString();
			state = new State(id, System.nanoTime(), response);
			request.setAttribute(STATE, state);
		}
		if (!response.isCommitted()) response.setHeader(HEADER, state.id);
		try (var scope = RequestLogs.scope(state.id)) {
			chain.doFilter(req, res);
		} finally {
			// Preserve the MVC template before a container /error dispatch can overwrite it.
			Object pattern = request.getAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE);
			if (pattern != null && request.getDispatcherType() != DispatcherType.ERROR) {
				request.setAttribute(ROUTE, ApiRequestObservationConvention.route(pattern.toString(), null));
			}
		}
	}

	// Container lifecycle, not filter return: async completion and error redispatch can follow doFilter.
	@Override public void requestDestroyed(ServletRequestEvent event) {
		if (!(event.getServletRequest() instanceof HttpServletRequest request)
				|| !(request.getAttribute(STATE) instanceof State state)) return;
		request.removeAttribute(STATE);
		var code = (junsik.reservation.global.exception.ErrorCode) request.getAttribute(HttpErrorMetric.class.getName());
		int status = state.response.getStatus();
		if (status < 400 && state.response.getHeader(HEADER) == null) return;
		Object pattern = request.getAttribute(ROUTE);
		String route = ApiRequestObservationConvention.route(pattern == null ? null : pattern.toString(), code);
		try (var scope = RequestLogs.scope(state.id)) {
			RequestLogs.write(status < 400 ? Level.DEBUG : Level.WARN, "http.request",
					status >= 500 ? "server_error" : status >= 400 ? "rejected" : "returned",
					b -> b.addKeyValue("method", METHODS.contains(request.getMethod()) ? request.getMethod() : "OTHER")
							.addKeyValue("route", route).addKeyValue("status", status)
							.addKeyValue("errorCode", code == null || code.getStatus().value() != status
									? status >= 400 ? "UNCLASSIFIED" : "NONE" : code.getCode())
							.addKeyValue("durationMs", (System.nanoTime() - state.start) / 1_000_000));
		}
	}
}
