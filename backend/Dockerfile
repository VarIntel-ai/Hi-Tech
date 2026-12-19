FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app
RUN useradd --create-home --uid 1000 app

COPY requirements.txt .
RUN pip install -r requirements.txt

COPY . .
RUN DJANGO_SECRET_KEY=collectstatic-only python manage.py collectstatic --noinput \
    && chmod +x docker-entrypoint.sh \
    && mkdir -p /app/media \
    && chown -R app:app /app

USER app
EXPOSE 8000
# The start runs the database upgrade first, which can take minutes (the organisations upgrade took 1m43s on live).
# Checks that fail during the 20-minute start period don't count, and a check every 3 s inside it marks the backend
# healthy as soon as it answers; frontend, worker and platform wait for that (depends_on: service_healthy).
HEALTHCHECK --interval=15s --timeout=5s --start-period=20m --start-interval=3s --retries=5 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health/', timeout=4)" || exit 1

ENTRYPOINT ["./docker-entrypoint.sh"]
CMD ["gunicorn", "config.wsgi:application", "--bind", "0.0.0.0:8000", "--workers", "3", "--timeout", "60", "--access-logfile", "-"]
