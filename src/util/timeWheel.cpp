#include "timeWheel.h"

#include <butil/logging.h>

#include <chrono>
#include <cstring>

TimeWheel::TimeWheel()
    : m_firstLevelCount(0),
      m_secondLevelCount(60),
      m_thirdLevelCount(0),
      m_steps(0),
      m_increaseId(0),
      m_elapsedMs(0) {
    std::memset(&m_timePos, 0, sizeof(m_timePos));
}

TimeWheel::~TimeWheel() {
    stop();
}

void TimeWheel::stop() {
    bool expected = true;
    if (m_running.compare_exchange_strong(expected, false)) {
        m_cv.notify_all();
        if (m_loopThread.joinable()) {
            m_loopThread.join();
        }
    }
}

void TimeWheel::loop() {
    while (m_running.load()) {
        std::vector<EventCallback_t> dueCallbacks;
        {
            std::unique_lock<std::mutex> lock(m_mutex);
            m_cv.wait_for(lock, std::chrono::milliseconds(m_steps),
                          [this]() { return !m_running.load(); });
            if (!m_running.load()) {
                break;
            }

            TimePos lastTimePos = m_timePos;
            m_elapsedMs += m_steps;
            TimePos pos = {0, 0, 0};
            getTriggerTimeFromInterval(m_steps, pos);
            m_timePos = pos;

            // 按层级检查发生进位的槽位（分钟变化时也顺带检查秒/毫秒槽，避免遗漏）
            if (pos.pos_min != lastTimePos.pos_min) {
                auto& eventList =
                    m_eventSlotList[m_timePos.pos_min + m_firstLevelCount + m_secondLevelCount];
                collectDueEvents(eventList, dueCallbacks);
            }
            if (pos.pos_sec != lastTimePos.pos_sec) {
                auto& eventList = m_eventSlotList[m_timePos.pos_sec + m_firstLevelCount];
                collectDueEvents(eventList, dueCallbacks);
            }
            if (pos.pos_ms != lastTimePos.pos_ms || m_firstLevelCount == 1) {
                auto& eventList = m_eventSlotList[m_timePos.pos_ms];
                collectDueEvents(eventList, dueCallbacks);
            }
        }

        // 在锁外执行回调，避免耗时网络任务阻塞时间轮和优雅退出
        for (auto cb : dueCallbacks) {
            if (cb != nullptr && m_running.load()) {
                cb();
            }
        }
    }
}

void TimeWheel::initTimeWheel(int steps, int maxMin) {
    if (steps <= 0 || 1000 % steps != 0 || maxMin <= 0) {
        LOG(ERROR) << "Invalid TimeWheel params: steps=" << steps << ", maxMin=" << maxMin;
        return;
    }
    stop();

    m_steps = steps;
    m_firstLevelCount = 1000 / steps;
    m_thirdLevelCount = maxMin;
    m_elapsedMs = 0;
    std::memset(&m_timePos, 0, sizeof(m_timePos));

    m_eventSlotList.clear();
    m_eventSlotList.resize(m_firstLevelCount + m_secondLevelCount + m_thirdLevelCount);

    m_running.store(true);
    m_loopThread = std::thread(&TimeWheel::loop, this);
}

void TimeWheel::createTimingEvent(int interval, EventCallback_t callback, bool runImmediately) {
    const int64_t maxIntervalMs = static_cast<int64_t>(m_thirdLevelCount) * 60 * 1000;
    if (callback == nullptr || m_steps <= 0 || interval < m_steps || interval % m_steps != 0 ||
        static_cast<int64_t>(interval) >= maxIntervalMs) {
        LOG(ERROR) << "Invalid timing event interval: " << interval
                   << " (steps=" << m_steps << ", maxMs=" << maxIntervalMs << ")";
        return;
    }

    {
        std::lock_guard<std::mutex> lock(m_mutex);
        Event_t event = {};
        event.interval = interval;
        event.cb = callback;
        event.timePos = m_timePos;
        event.nextTriggerMs = m_elapsedMs + interval;
        event.id = createEventId();
        insertEventToSlot(interval, event);
    }

    LOG(INFO) << "Scheduled timing event with interval=" << interval << "ms";

    if (runImmediately) {
        callback();
    }
}

int TimeWheel::createEventId() {
    return m_increaseId++;
}

void TimeWheel::getTriggerTimeFromInterval(int64_t intervalMs, TimePos_t& timePos) const {
    const int64_t curTime = getCurrentMs(m_timePos);
    const int64_t futureTime = curTime + intervalMs;

    timePos.pos_min = static_cast<int>((futureTime / (1000 * 60)) % m_thirdLevelCount);
    timePos.pos_sec = static_cast<int>((futureTime / 1000) % 60);
    timePos.pos_ms = static_cast<int>((futureTime % 1000) / m_steps);
}

int64_t TimeWheel::getCurrentMs(TimePos_t timePos) const {
    return static_cast<int64_t>(m_steps) * timePos.pos_ms +
           static_cast<int64_t>(timePos.pos_sec) * 1000 +
           static_cast<int64_t>(timePos.pos_min) * 60 * 1000;
}

void TimeWheel::collectDueEvents(std::list<Event_t>& eventList,
                                 std::vector<EventCallback_t>& dueCallbacks) {
    if (eventList.empty()) {
        return;
    }

    // 先把当前槽位事件移出，避免重插到同一槽位导致死循环
    std::list<Event_t> currentEvents;
    currentEvents.swap(eventList);

    for (auto& event : currentEvents) {
        const int64_t remaining = event.nextTriggerMs - m_elapsedMs;
        if (remaining <= 0) {
            dueCallbacks.push_back(event.cb);
            event.timePos = m_timePos;
            event.nextTriggerMs = m_elapsedMs + event.interval;
            insertEventToSlot(event.interval, event);
        } else {
            insertEventToSlot(remaining, event);
        }
    }
}

void TimeWheel::insertEventToSlot(int64_t delayMs, Event_t& event) {
    if (delayMs < m_steps) {
        delayMs = m_steps;
    }
    TimePos_t timePos = {0, 0, 0};
    getTriggerTimeFromInterval(delayMs, timePos);

    if (timePos.pos_min != m_timePos.pos_min) {
        m_eventSlotList[m_firstLevelCount + m_secondLevelCount + timePos.pos_min].push_back(event);
    } else if (timePos.pos_sec != m_timePos.pos_sec) {
        m_eventSlotList[m_firstLevelCount + timePos.pos_sec].push_back(event);
    } else {
        m_eventSlotList[timePos.pos_ms].push_back(event);
    }
}
